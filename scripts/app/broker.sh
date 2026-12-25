#!/bin/sh
set -eu
# Bundle the same release as services/Dockerfile with the app's own Bun runtime.
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
out=$PWD
cd "$stage"
curl -fsSL --retry 3 https://codeload.github.com/egeominotti/bunqueue/tar.gz/refs/tags/v2.8.61 -o source.tgz
bun -e 'if (new Bun.CryptoHasher("sha256").update(await Bun.file("source.tgz").bytes()).digest("hex") !== "da1b79f20454eabb8007a4c9cfe74edc9bda71e3a25b79af2174abddd613e7dc") throw Error("Bunqueue checksum mismatch")'
tar -xzf source.tgz
cd bunqueue-2.8.61
bun install --production --ignore-scripts --frozen-lockfile
bun build --target=bun src/main.ts --outfile "$out/bunqueue.js"
cp LICENSE "$out/bunqueue.LICENSE"
