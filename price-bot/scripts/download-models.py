"""Download pinned, public ONNX models. No customer data is uploaded."""
import os
import json
import hashlib
from pathlib import Path
from urllib.request import urlopen

root = Path(os.environ.get('PRICE_BOT_MODELS', Path(__file__).resolve().parent.parent / 'models'))
models = [
    ('semantic-model', 'Xenova/bge-small-zh-v1.5', '75c43b069aac4d136ba6bc1122f995fedcfd2781', 'BAAI/bge-small-zh-v1.5'),
    ('semantic-reranker', 'Xenova/bge-reranker-base', '280bcc27a84e0b898c251e06fddb25171bd9b101', 'BAAI/bge-reranker-base'),
]
for folder, model, revision, original in models:
    target = root / folder
    target.mkdir(parents=True, exist_ok=True)
    hashes = {}
    for name in ['tokenizer.json', 'config.json', 'onnx/model_int8.onnx']:
        path = target / Path(name).name
        tmp = path.with_suffix(path.suffix + '.part')
        with urlopen(f'https://huggingface.co/{model}/resolve/{revision}/{name}', timeout=120) as response, tmp.open('wb') as output:
            while block := response.read(1024 * 1024):
                output.write(block)
        tmp.replace(path)
        hashes[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
    (target / 'source.json').write_text(json.dumps({'model': model, 'revision': revision, 'originalModel': original, 'sha256': hashes}, indent=2), encoding='utf-8')
    print(folder + ' ready', flush=True)
