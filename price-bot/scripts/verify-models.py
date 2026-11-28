"""Verify offline model files against a pinned-revision source manifest."""
import hashlib
import json
import os
from pathlib import Path
root = Path(os.environ.get('PRICE_BOT_MODELS', Path(__file__).resolve().parent.parent / 'models'))
expected = {
    'semantic-model': ('Xenova/bge-small-zh-v1.5', '75c43b069aac4d136ba6bc1122f995fedcfd2781'),
    'semantic-reranker': ('Xenova/bge-reranker-base', '280bcc27a84e0b898c251e06fddb25171bd9b101'),
}
for folder, (model, revision) in expected.items():
    target = root / folder
    source = json.loads((target / 'source.json').read_text(encoding='utf-8-sig'))
    assert source['model'] == model and source['revision'] == revision, 'Unexpected model revision'
    for name in ['tokenizer.json', 'config.json', 'model_int8.onnx']:
        actual = hashlib.sha256((target / name).read_bytes()).hexdigest()
        assert actual == source['sha256'][name], 'Model checksum mismatch: ' + folder + '/' + name
    print(folder + ' checksums verified', flush=True)
