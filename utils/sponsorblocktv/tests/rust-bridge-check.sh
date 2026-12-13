#!/bin/sh
# Host-only integration checks. Does not install packages or access a router.
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$repo/utils/sponsorblocktv/rust"
cargo test --locked --offline --all-features
cargo build --locked --offline --features discovery --bin sponsorblocktv-cast-bridge
target=$(cargo metadata --locked --offline --format-version 1 --no-deps |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])')
export SBTV_RUST_BRIDGE="$target/debug/sponsorblocktv-cast-bridge"
cd "$repo"
python3 -B utils/sponsorblocktv/tests/rust-bridge-contract.py -v
python3 -B -m unittest discover -s development/sponsorblocktv/tests -v
