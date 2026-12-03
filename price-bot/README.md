# 乐檬企业微信查价机器人

独立部署在 `inventory-alert/price-bot`，通过企业微信智能机器人长连接接收查询，不需要开放入站端口。使用范围由企业微信端管理。现有库存预警服务保持独立运行。

## 查询和价格口径

- 优先匹配昨日实际有发货的商品；无匹配则在最近 30 个业务日中逐日回查。不会将完整档案的所有同名商品一次推给用户。超过窗口无记录会明确提示，不能据此认定档案中不存在商品。
- 中文 BGE 向量模型与重排序模型在服务器 CPU 本地运行，结合简称、分词、商品代码匹配。等级、糖分、脂肪属性仍受约束。语义相近的商品带提示，用户可核对名称。
- 首条列表展示配店价与玉泉路店售价；回复序号查看基本单价、原始配送单价、规格、换算依据、审核时间、适用门店及单号。每人会话独立，候选保留 15 分钟。
- 配店价取该商品最近一个有匹配发货的业务日内，**最后审核的一笔正向调出记录**；同一审核时间按单号数值排序。它是具体一笔单据的价格，**不是所有门店均价，也不固定为玉泉路店的配店价**。基本单价取 `basic_price`，单位取 `item_unit`；不使用配送单价除以档案规格来反推。
- 玉泉路店固定编号 3，按内部商品编号及销售规格代码准确关联，取 `branch_item_regular_real_price`（最终应用标准售价）。它不代表每笔收银成交价或全部促销价格；零价标注待核实，缺失时不借用活动款或其他规格。
- 公斤、kg 换算成斤：单价除以 2。克、吨等按重量换算；非重量基本单位按原单位显示。门店换算仅用门店自身规格换算率，不借用配送率。列表通常保留两位小数，详情保留源值。
- 按上海时间运行。每 15 分钟刷新门店售价；发货数据跨日自动刷新，并每 6 小时重新核对近 30 日。刷新只在整批成功后替换快照；失败保留旧数据并记录错误，跨日数据过期后暂停报价。门店刷新超过 30 分钟会提示延迟。
- 刷新成功后重置候选列表，避免旧序号对应新数据；重新输入关键词即可继续查询。
- 商品目录变化时，先释放旧模型再重载索引，控制 2 GB 服务器的瞬时内存用量；短暂重载期间提示稍后重试。

## 环境

Linux、systemd、Node.js 24+、Python 3.10–3.12，支持 x86_64 CPU，无需 GPU。两份量化 ONNX 模型合计约 300 MB；模型不进 Git。建议至少 2 核、2 GB 可用内存和 2 GB 可用磁盘，实际用量须在目标服务器验收。首次安装需要访问 PyPI、npm registry、Hugging Face；日常运行只访问乐檬 API 与企业微信。

模型固定版本见 `scripts/download-models.py`。依赖版本见锁文件与 `requirements.txt`。商业数据、快照、语义索引、日志及凭据均不在仓库内。

## 首次部署

先从 GitHub 取得本目录。以下命令须在目标服务器运行：

```bash
# 创建 /opt/lemon-price-bot、Python 虚拟环境并下载依赖、模型。
# 使用库存预警已有 Node：/opt/inventory-alert-runtime/bin/node。
# 不覆盖已有安装；Python 缺失时先安装 3.10–3.12 和 venv。
bash /path/to/price-bot/deploy/prepare.sh /path/to/price-bot
```

服务器无法访问模型站点时，可从已验证的本地模型创建离线包，在模型目录的 `source.json` 中记录各文件 SHA256，再传到服务器。设置 `MODEL_SEED=/path/to/models` 后执行准备脚本，即可跳过在线模型下载；仍会核对固定版本和文件校验和。模型包和凭据不进入 GitHub。

门店售价查询遇到乐檬返回的滚动保留期限制时，自动按服务端明确返回的最早可查询时间重试一次，并在本进程的后续批次复用；跨月边界再次变化时重新适配。不会将日期随意改成昨日，也不会静默缩短发货历史窗口。失败日志包含接口名称，便于定位。

准备脚本只安装服务定义，不会启动机器人。将凭据按 `deploy/credentials.env.example` 写入 `/etc/lemon-price-bot/credentials.env`，文件权限设为 `600`。需要 `WECOM_BOT_ID`、`WECOM_BOT_SECRET`、`LEMON_AGI_TOKEN`。乐檬 token 应具有下面四个只读接口的访问能力，并且可查询管理中心 99 与玉泉路店 3。若已有库存预警的 token，仅复用该 token，不能复制其他应用密钥或整份配置。

在启动前以 root 完成只读数据校验：

```bash
set -a
source /etc/lemon-price-bot/credentials.env
set +a
export PRICE_BOT_DATA=/var/lib/lemon-price-bot
export PRICE_BOT_MODELS=/opt/lemon-price-bot/models
export PRICE_BOT_PYTHON=/opt/lemon-price-bot/.venv/bin/python
/opt/inventory-alert-runtime/bin/node /opt/lemon-price-bot/scripts/sync.mjs
```

确认本地旧机器人已停止，再启用服务器常驻实例，避免同一 BOT 的连接互相替换：

```bash
systemctl enable --now lemon-price-bot
systemctl is-active lemon-price-bot
systemctl is-enabled lemon-price-bot
journalctl -u lemon-price-bot -n 30 --no-pager
PRICE_BOT_DATA=/var/lib/lemon-price-bot /opt/inventory-alert-runtime/bin/node /opt/lemon-price-bot/scripts/health.mjs
```

`authenticated` 表示企业微信鉴权成功，随后应有心跳；还须从企业微信发送商品名称，验证首条两种价格和序号详情。服务开机启动，网络断开或进程退出后由 systemd 重启。日志不记录密钥、提问文本或完整报价内容。日志轮转由服务器 journald 配置管理。

如果 prepare 中途失败，已创建的 `/opt/lemon-price-bot` 会保留，先查看失败原因，再从对应安装步骤继续；不要盲目删除正在运行的目录。

## 更新、停止、回退

更新前将 `/opt/lemon-price-bot` 复制到独立备份目录，记录当前提交；测试新版本后，`systemctl stop lemon-price-bot`，仅替换代码与锁定依赖，再 `systemctl start lemon-price-bot`。保留 `/etc/lemon-price-bot` 和 `/var/lib/lemon-price-bot`。需回退时停止服务、恢复备份代码和依赖并启动，核对健康状态。单独停止或取消开机启动：

```bash
systemctl stop lemon-price-bot
systemctl disable lemon-price-bot
```

## 本地开发与测试

```bash
npm ci --ignore-scripts
npm test
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/download-models.py
# 配好环境变量后执行：
npm run sync
PRICE_BOT_PYTHON="$PWD/.venv/bin/python" npm start
```

自动测试使用合成商品与价格，覆盖等级约束、历史回查、会话隔离、基本单价口径、独立售价单位、空价和零价、单据选择、分页覆盖及 API 失败。真实模型效果需要本地模型与合法数据单独验收。

乐檬接口：

- `nhsoft.report.ai.purchasegrossanalysis.find`：管理中心 99，按商品及操作日确定净正向发货候选。
- `nhsoft.ama.ai.transfer.out.order.find`：分页取已审核单据，按业务日、调出中心及正向实际数量过滤；同时查询审核与制单时间窗口，包含前一晚的提前制单。
- `nhsoft.base.ai.item.find`：补充类别及商品别称。
- `nhsoft.retail.ai.branchitem.realprice.find`：玉泉路店实际标准售价。

接口明确报错、分页不完整、单据明细可能被截断或报表与单据覆盖不一致时，本轮刷新失败，避免发布不完整的最新价格。

品种名称存在直接匹配时优先精确候选，再按发货日期回查；只有无直接匹配才启用语义相近商品。整句问价会提取商品名。历史配店价按实际发货日标注，门店售价仍使用当前查询时间。
