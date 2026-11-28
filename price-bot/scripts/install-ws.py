"""Install the single pure-JS dependency with the package-lock checksum."""
import base64
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import tarfile
from urllib.request import urlopen

root = Path(__file__).resolve().parent.parent
lock = json.loads((root / 'package-lock.json').read_text(encoding='utf-8'))
package = lock['packages']['node_modules/ws']
with urlopen(package['resolved'], timeout=60) as response:
    archive = response.read(4 * 1024 * 1024)
actual = 'sha512-' + base64.b64encode(hashlib.sha512(archive).digest()).decode('ascii')
if actual != package['integrity']:
    raise RuntimeError('ws package integrity mismatch')
dest = root / 'node_modules' / 'ws'
dest.mkdir(parents=True, exist_ok=True)
with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tar:
    for member in tar:
        parts = PurePosixPath(member.name).parts
        if not parts or parts[0] != 'package' or '..' in parts or member.issym() or member.islnk():
            raise RuntimeError('Invalid archive member')
        if member.isfile():
            path = dest.joinpath(*parts[1:])
            path.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(member) as stream:
                path.write_bytes(stream.read())
print('ws ' + package['version'] + ' installed; checksum verified')
