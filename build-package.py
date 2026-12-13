#!/usr/bin/env python3
"""Build the widget as a FreeBSD package on the target OPNsense release."""

import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path


def main():
    source = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=source / 'dist')
    output = parser.parse_args().output.resolve()
    output.mkdir(parents=True, exist_ok=True)

    root = source / 'root'
    manifest = json.loads((source / 'manifest.json').read_text(encoding='utf-8'))
    manifest['files'] = {
        name: hashlib.sha256((root / name.lstrip('/')).read_bytes()).hexdigest()
        for name in manifest['files']
    }
    with tempfile.TemporaryDirectory(prefix='cellular-widget-') as scratch:
        path = Path(scratch) / 'manifest.json'
        path.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
        subprocess.run(['pkg', 'create', '-M', str(path), '-r', str(root), '-o', str(output)], check=True)


if __name__ == '__main__':
    main()
