"""Regenerate cross-language fixtures with Python zipfile + cryptography.

The ephemeral signing private key is discarded; only its public key is stored.
Run from any directory. Runtime/unit tests do not require Python.
"""
import hashlib
import io
import json
import struct
import zipfile
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import hashes, serialization

image = bytearray(256)
image[0] = 0xE9
struct.pack_into('<H', image, 12, 32)
struct.pack_into('<I', image, 32, 0xABCD5432)
image[48:53] = b'1.2.3'
image[80:84] = b'demo'
image[176:208] = b'\x33' * 32
manifest = {
    'schema': 'esp-iris-system-update/0.2',
    'target': {'chip_id': 32, 'flash_size': 16777216},
    'target_layout_sha256': '11' * 32,
    'components': [{'id': 1, 'kind': 'application', 'target_offset': 2097152,
                    'size': len(image), 'sha256': hashlib.sha256(image).hexdigest(), 'file': 'app.bin'}],
}
key = ec.generate_private_key(ec.SECP256R1())
out = Path(__file__).parent
(out / 'python-public.pem').write_bytes(key.public_key().public_bytes(
    serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))
for signed in [False, True]:
    if signed:
        manifest['signature'] = {'algorithm': 'ecdsa-p256-sha256', 'key_id': 'fixture'}
    raw = json.dumps(manifest, indent=2).encode()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('manifest.json', raw)
        archive.writestr('app.bin', image)
        if signed:
            archive.writestr('manifest.sig', key.sign(raw, ec.ECDSA(hashes.SHA256())))
    (out / f'python-{"signed" if signed else "unsigned"}.irisfw').write_bytes(buf.getvalue())
