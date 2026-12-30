# Compatibility fixtures

- `golden_vectors.json`: unchanged ESP-Iris 0.3.0 normative vectors (Apache-2.0); see root NOTICE for source and specification digest.
- `python-unsigned.irisfw`, `python-signed.irisfw`: synthetic, non-bootable ESP application descriptor fixtures, produced by Python `zipfile` and `cryptography`.
- `python-public.pem`: verification-only public key; the ephemeral signing private key is discarded.
- `generate.py`: optional fixture regeneration, requiring Python and cryptography. No Python dependencies are needed to run the SDK test suite.

Both archives have been accepted by the reference Python `load_system_update_bundle()`; the signed archive requires the checked-in public key. These files must never be used for hardware flashing.
