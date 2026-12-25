#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/runtime/scripts/app" dist
cp package.json bun.lock tsconfig.json "$stage/runtime/"
for manifest in backend/package.json frontend/package.json backend-e2e/package.json packages/*/package.json services/*/package.json; do
  mkdir -p "$stage/runtime/${manifest%/*}"
  cp "$manifest" "$stage/runtime/$manifest"
done
cp scripts/app/{host,exit-with-parent}.mjs "$stage/runtime/scripts/app/"
cp scripts/app/{launcher,dependencies}.mjs "$stage/"
cp -R dist/frontend "$stage/runtime/public"
for package in anime-mapping contract service-contracts service-configuration source-metadata-extractor vpn-guard; do
  cp -R "packages/$package/dist" "$stage/runtime/packages/$package/"
done
for workspace in backend services/{media-catalog,list-service,sources,media-load}; do
  cp -R "$workspace/src" "$workspace/tsconfig.json" "$stage/runtime/$workspace/"
done
cp -R services/media-catalog/assets "$stage/runtime/services/media-catalog/"
cd "$stage/runtime"
bun install --production --frozen-lockfile --filter @miauwatch/backend --filter @miauwatch/media-catalog \
  --filter @miauwatch/list-service --filter @miauwatch/sources-service --filter @miauwatch/media-load-service
sh "$root/scripts/app/broker.sh"
# Only these two detectors are enabled by backdrop-face-focus. Leave licenses in place.
find ./node_modules/@vladmandic/human/models -type f \
  \( -name '*.bin' -o -name '*.json' \) ! -name 'blazeface.*' ! -name 'centernet.*' > ../unused-models
# Solid compression shares the dictionary across repeated dependency trees.
COPYFILE_DISABLE=1 tar -cJf ../runtime.tar.xz -X ../unused-models \
  --exclude='*.map' --exclude='*.d.ts' --exclude='*.test.ts' \
  --exclude='__mocks__' --exclude='__test-utils__' .
cd ..
bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig launcher.mjs --outfile "$root/dist/miauwatch"
