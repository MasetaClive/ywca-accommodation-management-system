"""Compatibility entry point. No application paths, versions, tests or evidence are hardcoded here."""
from pathlib import Path
import os, subprocess, sys
script = Path(__file__).resolve().parent / 'release' / 'package.mjs'
node = os.environ.get('YWCA_RELEASE_NODE', 'node')
raise SystemExit(subprocess.call([node, str(script), *sys.argv[1:]]))
