"""Offline Chinese embeddings. Stdout is a JSON-lines protocol for the bot."""
import sys
import os
from pathlib import Path
ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get('PRICE_BOT_DATA', str(ROOT.parent / 'data')))
MODELS = Path(os.environ.get('PRICE_BOT_MODELS', str(ROOT.parent / 'models')))
sys.stdout.reconfigure(encoding='utf-8')
sys.stdin.reconfigure(encoding='utf-8')
import hashlib
import json
import time
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MODEL = MODELS / 'semantic-model'
tokenizer = Tokenizer.from_file(str(MODEL / 'tokenizer.json'))
tokenizer.enable_truncation(max_length=128)
tokenizer.enable_padding()
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
session = ort.InferenceSession(str(MODEL / 'model_int8.onnx'), sess_options=options, providers=['CPUExecutionProvider'])
input_names = {entry.name for entry in session.get_inputs()}
RERANKER = MODELS / 'semantic-reranker'
rerank_tokenizer = Tokenizer.from_file(str(RERANKER / 'tokenizer.json'))
rerank_tokenizer.enable_truncation(max_length=128)
rerank_tokenizer.enable_padding()
rerank_session = ort.InferenceSession(str(RERANKER / 'model_int8.onnx'), sess_options=options, providers=['CPUExecutionProvider'])
rerank_input_names = {entry.name for entry in rerank_session.get_inputs()}

def embed(texts):
    encodings = tokenizer.encode_batch(texts)
    arrays = {
        'input_ids': np.asarray([item.ids for item in encodings], dtype=np.int64),
        'attention_mask': np.asarray([item.attention_mask for item in encodings], dtype=np.int64),
        'token_type_ids': np.asarray([item.type_ids for item in encodings], dtype=np.int64),
    }
    outputs = session.run(None, {name: arrays[name] for name in input_names})
    vectors = outputs[0][:, 0, :].astype(np.float32)
    return vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)

snapshot = json.loads((DATA / 'product-bot-snapshot.json').read_text(encoding='utf-8'))
products = snapshot['products']
documents = [f"商品名称：{p['name']}；商品分类：{p.get('category', '')}；包装规格：{p.get('spec', '')}" for p in products]
fingerprint = hashlib.sha256((json.dumps(documents, ensure_ascii=False) + (MODEL / 'source.json').read_text(encoding='utf-8-sig')).encode()).hexdigest()
cache = DATA / 'product-semantic-index.npz'
vectors = None
if cache.exists():
    try:
        with np.load(cache, allow_pickle=False) as data:
            if str(data['fingerprint']) == fingerprint and len(data['vectors']) == len(products):
                vectors = data['vectors']
    except (OSError, ValueError, KeyError):
        vectors = None
if vectors is None and documents:
    vectors = np.concatenate([embed(documents[i:i + 16]) for i in range(0, len(documents), 16)], axis=0)
    temporary = cache.with_suffix('.tmp.npz')
    np.savez_compressed(temporary, fingerprint=fingerprint, vectors=vectors)
    temporary.replace(cache)
if not documents:
    vectors = np.empty((0, 512), dtype=np.float32)

def rank(query):
    if not products:
        return []
    scores = vectors @ embed([query])[0]
    selected = np.argsort(-scores)[:24]
    logits = []
    for start in range(0, len(selected), 4):
        indices = selected[start:start + 4]
        pairs = rerank_tokenizer.encode_batch([(query, documents[int(i)]) for i in indices])
        arrays = {
            'input_ids': np.asarray([item.ids for item in pairs], dtype=np.int64),
            'attention_mask': np.asarray([item.attention_mask for item in pairs], dtype=np.int64),
            'token_type_ids': np.asarray([item.type_ids for item in pairs], dtype=np.int64),
        }
        batch = rerank_session.run(None, {name: arrays[name] for name in rerank_input_names})[0].reshape(-1)
        logits.extend(float(value) for value in batch)
    ranking = [{'num': products[int(i)]['num'], 'score': round(float(1 / (1 + np.exp(-value))), 6), 'embeddingScore': round(float(scores[i]), 6)} for i, value in zip(selected, logits)]
    return sorted(ranking, key=lambda row: row['score'], reverse=True)

if len(sys.argv) > 1 and sys.argv[1] == '--evaluate':
    queries = ['3a榴莲', '4a榴莲', '榴莲绑带', '包榴莲的橡皮筋', '榴莲垫纸', '给榴莲吸油的纸', '装榴莲的箱子', '开榴莲的工具', '脱脂奶', '苹果', '车厘子', '完全不存在的商品XYZ987']
    names = {p['num']: p['name'] for p in products}
    results = []
    for q in queries:
        started = time.perf_counter()
        ranked = rank(q)
        results.append({'query': q, 'seconds': round(time.perf_counter() - started, 3), 'top': [{**r, 'name': names[r['num']]} for r in ranked[:6]]})
    (ROOT / 'semantic-evaluation.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(results, ensure_ascii=False), flush=True)
    sys.exit(0)

print(json.dumps({'event': 'ready', 'model': 'bge-small-zh-v1.5+bge-reranker-base', 'count': len(products)}), flush=True)
for line in sys.stdin:
    request = None
    try:
        request = json.loads(line)
        result = rank(str(request['query'])[:160])
        print(json.dumps({'id': request['id'], 'ranking': result}), flush=True)
    except Exception as error:
        print(json.dumps({'id': request.get('id') if isinstance(request, dict) else None, 'error': type(error).__name__}), flush=True)
