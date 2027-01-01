#!/bin/sh
# Deterministic fixture: exact manager functions with a fake verified CLI.
# Does not run actual router code, touch /usr, or open a TV connection.
set -eu
cd "$(dirname "$0")/../.."
source_file=utils/sponsorblocktv/files/core/sponsorblocktv-core
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed -n '/^live_command_unavailable() {/,/^verify_elf() {/p' "$source_file" | sed '$d' > "$tmp/function.sh"
. "$tmp/function.sh"
is_uint() { case "$1" in ''|*[!0-9]*) return 1;; esac; [ "${#1}" -le 9 ]; }
is_digest() { [ "${#1}" = 64 ] || return 1; case "$1" in *[!0-9a-f]*) return 1;; *) return 0;; esac; }
generation=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
device=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
other=dddddddddddddddddddddddddddddddd
ticket=cccccccccccccccccccccccccccccccc:9
ROOT=$tmp/core
export CALLS="$tmp/calls" MODE=normal
mkdir -p "$ROOT/releases/$generation"
: > "$CALLS"
ready_id() { [ "$MODE" != not_ready ] || return 1; printf '%s\n' "$generation"; }
field() { [ "$2" = '@.protocol_api' ] || return 1; printf '%s\n' 1; }
cat > "$ROOT/releases/$generation/sponsorblocktvctl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$CALLS"
case "$*" in
  '--json core-info')
    [ "$MODE" != coreinfo_error ] || exit 5
    printf '%s\n' "$MODE";;
  '--json playback '*)
    [ "$MODE" != send_timeout ] || { printf '%s\n' '{"v":1,"ok":false,"error":{"code":"TIMEOUT"}}'; exit 5; }
    printf '%s\n' '{"v":1,"ok":true,"result":{"accepted":true,"command_id":"cccccccccccccccccccccccccccccccc:9"}}';;
  '--json dry-run '*) printf '%s\n' '{"v":1,"ok":true,"result":{"schema":1,"active":true,"events":[]}}';;
  '--json channel-context '*)
    printf '%s\n' '{"v":1,"ok":true,"result":{"video_id":"video123456","context":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:1"}}' ;;
  '--json settings '*)
    printf '%s\n' '{"v":1,"ok":true,"result":{"changed":true}}' ;;
  '--json snooze '*)
    printf '%s\n' '{"v":1,"ok":true,"result":{"snooze":{"mode":"15m","active":true,"remaining_ms":900000}}}' ;;
  '--json command status '*)
    printf '%s\n' '{"v":1,"ok":true,"result":{"command_id":"cccccccccccccccccccccccccccccccc:9","state":"sent"}}';;
  *) exit 99;;
esac
EOF
chmod +x "$ROOT/releases/$generation/sponsorblocktvctl"
# Model the local jsonfilter fields read from authenticated Core info. The real
# native JSON implementation is exercised by OpenWrt runtime, not this fixture.
jsonfilter() {
    [ "$1" = -s ] && [ "$3" = -e ] || return 1
    [ "$2" != malformed ] || return 1
    case "$4" in
       '@.v'|'@.result.protocol_api') printf '%s\n' 1;;
       '@.ok') printf '%s\n' true;;
       '@.result.binary') printf '%s\n' sponsorblocktvctl;;
       '@.result.capabilities[*]')
         case "$2" in
             legacy) printf '%s\n' status health;;
             normal|send_timeout) printf '%s\n' status health playback.control command.status dry_run.start dry_run.status dry_run.stop;;
             *) return 1;;
         esac;;
       *) return 1;;
    esac
}
bad() {
    : > "$CALLS"
    result=$(live_command "$@")
    [ "$result" = '{"v":1,"ok":false,"error":{"code":"UNAVAILABLE"}}' ]
    [ ! -s "$CALLS" ]
}
bad send "$device" shell 0 ''
bad send "$device" pause 1 ''
bad send "$device" pause 0 "foo"
bad send "$device" volume 101 ''
bad send "$device" volume -1 ''
bad send "$device" mute 2 ''
bad send "$device" seek 604801 ''
bad send "$device" skip_segment 1024 ''
bad send "$device" dpad 0 'LEFT;echo'
bad send "$device" dpad 1 LEFT
bad send "$device" next 0 '' extra
bad send 'bad;echo' pause 0 ''
bad status "$device" 'bad:1'
bad status "$device" cccccccccccccccccccccccccccccccc:0
bad status "$device" "$ticket" extra
for verb in start status stop; do
  bad "dry-run-$verb" 'bad;echo'
  bad "dry-run-$verb" "$device" extra
  : > "$CALLS"
  MODE=normal
  live_command "dry-run-$verb" "$device" >/dev/null
  [ "$(cat "$CALLS")" = "$(printf '%s\n' '--json core-info' "--json dry-run $verb $device")" ]
done
MODE=legacy; : > "$CALLS"
[ "$(live_command dry-run-start "$device")" = '{"v":1,"ok":false,"error":{"code":"UNSUPPORTED"}}' ]
[ "$(cat "$CALLS")" = '--json core-info' ]
MODE=normal
bad unsupported "$device"
bad channel-context "$device" extra
bad channel-context 'bad;echo'
: > "$CALLS"
live_command channel-context "$device" >/dev/null
[ "$(cat "$CALLS")" = "--json channel-context $device" ]
bad snooze "$device" '1h;echo'
bad snooze "$device" 15m extra
bad snooze 'bad;echo' 15m
: > "$CALLS"
live_command snooze "$device" 15m >/dev/null
[ "$(cat "$CALLS")" = "--json snooze $device 15m" ]
revision=cccccccccccccccccccccccccccccccc:0
bad settings-get "$device" extra
bad settings-reset "$device" cccccccccccccccccccccccccccccccc:00
bad settings-reset "$device" 'invalid:0'
bad settings-profile-save "$device" "$revision" ''
bad settings-schedule "$device" "$revision" ''
: > "$CALLS"
live_command settings-get "$device" >/dev/null
[ "$(cat "$CALLS")" = "--json settings get $device" ]
: > "$CALLS"
live_command settings-reset "$device" "$revision" >/dev/null
[ "$(cat "$CALLS")" = "--json settings reset $device $revision" ]
: > "$CALLS"
live_command settings-profile-save "$device" "$revision" 'Evening profile' >/dev/null
[ "$(cat "$CALLS")" = "--json settings profile.save $device $revision Evening profile" ]
: > "$CALLS"
schedule='{"enabled":false,"windows":[]}'
live_command settings-schedule "$device" "$revision" "$schedule" >/dev/null
[ "$(cat "$CALLS")" = "--json settings schedule $device $revision $schedule" ]
MODE=not_ready; bad send "$device" pause 0 ''; MODE=normal
: > "$CALLS"
result=$(live_command send "$device" pause 0 '')
printf '%s\n' "$result" | grep -Fq '"accepted":true'
[ "$(cat "$CALLS")" = "$(printf '%s\n' '--json core-info' "--json playback $device pause")" ]
for argv in 'volume 70' 'mute 1' 'seek 60' 'skip_segment 2'; do
    set -- $argv
    : > "$CALLS"
    live_command send "$device" "$1" "$2" '' >/dev/null
    [ "$(tail -n 1 "$CALLS")" = "--json playback $device $1 $2" ]
done
: > "$CALLS"
live_command send "$device" dpad 0 LEFT >/dev/null
[ "$(tail -n 1 "$CALLS")" = "--json playback $device dpad LEFT" ]
: > "$CALLS"
live_command status "$other" "$ticket" >/dev/null
[ "$(cat "$CALLS")" = "--json command status $other $ticket" ]
MODE=legacy; : > "$CALLS"
[ "$(live_command send "$device" pause 0 '')" = '{"legacy_before_send":true}' ]
[ "$(cat "$CALLS")" = '--json core-info' ]
for MODE in malformed coreinfo_error; do
    : > "$CALLS"
    [ "$(live_command send "$device" pause 0 '')" = '{"v":1,"ok":false,"error":{"code":"UNAVAILABLE"}}' ]
    [ "$(cat "$CALLS")" = '--json core-info' ]
done
MODE=send_timeout; : > "$CALLS"
if live_command send "$device" pause 0 '' > "$tmp/reply"; then exit 1; fi
grep -Fq '"TIMEOUT"' "$tmp/reply"
[ "$(cat "$CALLS")" = "$(printf '%s\n' '--json core-info' "--json playback $device pause")" ]
grep -Fq 'if lifecycle_enter; then :; else' "$source_file"
grep -Fq 'trap lifecycle_leave EXIT' "$source_file"
grep -Fq 'live-command) shift; live_command "$@";;' "$source_file"
grep -Fq 'ctl="$ROOT/releases/$id/sponsorblocktvctl"' "$source_file"
grep -Fq 'exec /usr/sbin/sponsorblocktv-core live-command "$@"' utils/sponsorblocktv/files/core/sponsorblocktv-command
printf '%s\n' 'PASS fixed backend dispatch, malformed and malicious arguments, one mutation, pre-mutation legacy marker, exact command status and lifecycle source guard'
