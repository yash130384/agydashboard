#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
env -u PYTHONPATH -u PYTHONHOME -u VIRTUAL_ENV PATH=/usr/bin:/bin \
  blender -b --factory-startup --python tools/build_house_glb.py -- data/floorplan.json static/models/house.glb
