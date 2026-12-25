#!/bin/sh
# Sets up a Kindle that is connected by USB: finds ioBroker, offers its dashboards, copies the program.
# Start on macOS or Linux:  sh setup.sh [folder of the Kindle]
# Only for tests: KD_ROOT (where /Volumes and /media are), KD_SUBNETS (such as 192.168.1), KD_PORT.

LC_ALL=C # bytes in, bytes out: names may hold any letter
export LC_ALL
PROGRAM=$(dirname "$0")/kindledashboard
PORT=${KD_PORT:-8080}
TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT
trap 'printf "\nStopped. Settings not saved.\n"; exit 130' INT TERM HUP

# --- Asking -----------------------------------------------------------------------------------------------------------

# ask <question> [default]: the answer is in $answer
ask() {
    if [ -n "$2" ]; then printf '%s [%s]: ' "$1" "$2"; else printf '%s: ' "$1"; fi
    IFS= read -r answer || { printf '\nNo more input. Settings not saved.\n'; exit 1; }
    answer=$(printf '%s\n' "$answer" | tr -d '\000-\011\013-\037\177' | sed 's/^ *//; s/ *$//')
    [ -n "$answer" ] || answer=$2
}

confirm() {
    ask "$1 (y/n)" "$2"
    case $answer in [yYjJ]*) return 0 ;; *) return 1 ;; esac
}

# choose <question> <file> <default>: offers the lines of the file. $answer is the chosen line,
# or whatever else was typed; then the result is false.
choose() {
    awk '{ printf "  %d) %s\n", NR, $0 }' "$2"
    ask "$1" "$3"
    if [ "$answer" != "$3" ]; then
        case $answer in
            *[!0-9]*) ;;
            *)
                line=$(awk -v n="$answer" 'NR == n' "$2")
                [ -z "$line" ] || answer=$line
                ;;
        esac
    fi
    listed "$answer" "$2"
}

listed() { [ -n "$1" ] && grep -qxF -e "$1" "$2"; }

# --- ioBroker ---------------------------------------------------------------------------------------------------------

# Without the user's curl settings and proxies: this is about the own network.
fetch() { curl -q -4 -s --noproxy '*' "$@" 2>/dev/null; }

# The private /24 networks of this computer, in the order of its interfaces.
# Only lines with a broadcast address: that leaves out loopback and most VPNs.
# ponytail: at most four networks and always /24; elsewhere the address is typed
networks() {
    { ifconfig || ip -4 addr; } 2>/dev/null | awk '
        /broadcast|Bcast|brd/ && match($0, /inet (addr:)?[0-9.]+/) {
            address = substr($0, RSTART, RLENGTH)
            sub(/.*[ :]/, "", address)
            split(address, p, ".")
            net = p[1] "." p[2] "." p[3]
            private = p[1] == 10 || (p[1] == 192 && p[2] == 168) || (p[1] == 172 && p[2] >= 16 && p[2] <= 31)
            if (private && !seen[net]++ && ++n <= 4) print net
        }'
}

# Asks every address at once; the adapters found are in $TMP/found
search() {
    rm -rf "$TMP/hits"
    mkdir "$TMP/hits"
    for net in ${KD_SUBNETS-$(networks)}; do
        ( # macOS allows a terminal only 256 open files, too few for 254 connections
            ulimit -S -n 1024 2>/dev/null
            fetch -f -Z --parallel-max 254 --connect-timeout 2 -m 4 "http://$net.[1-254]:$PORT/dashboards" -o "$TMP/hits/$net.#1"
        )
    done
    for hit in "$TMP"/hits/*; do
        if [ -f "$hit" ] && is_adapter "$hit"; then
            printf 'http://%s:%s\n' "${hit##*/}" "$PORT"
        fi
    done > "$TMP/found"
}

is_adapter() { [ "$(sed -n 1p "$1" | tr -d '\000')" = kindledashboard ]; }

# probe <address>: $kind is adapter, old, other or none; $TMP/names holds the dashboards, $ip the numeric address
probe() {
    : > "$TMP/names"
    : > "$TMP/reply"
    kind=none
    ip=$(fetch --connect-timeout 3 -m 8 -o "$TMP/reply" -w '%{remote_ip}' "$1/dashboards") || return 0
    if is_adapter "$TMP/reply"; then
        kind=adapter
        # Whatever answers there is shown and saved: no control characters, nothing that breaks an address.
        sed 1d "$TMP/reply" | tr -d '\000-\011\013-\037\177' | grep -v -e '[ /?#%]' -e '^$' > "$TMP/names"
    elif [ "$(fetch -m 8 "$1/health" | tr -d '\000')" = '{"status":"ok"}' ]; then
        kind=old
    else
        kind=other
    fi
}

# use_server <typed address>: checks it and sets $SERVER
use_server() {
    address=${1#http://}
    address=${address%%/*}
    case $address in *:*) ;; *) address=$address:$PORT ;; esac
    host=${address%:*}
    port=${address##*:}
    case $host in '' | *[!A-Za-z0-9._-]*) port= ;; esac
    case $port in
        '' | *[!0-9]*)
            printf 'Not a valid address: %s\nExamples: 192.168.1.10, fuji, http://fuji:8080\n' "$1"
            return 1
            ;;
    esac
    if [ "$host" = localhost ]; then
        echo 'On the Kindle, "localhost" is the Kindle itself. Enter the IP address of this computer.'
        return 1
    fi

    probe "http://$address"
    case $kind in
        none)
            printf 'No answer from http://%s\n' "$address"
            confirm 'Use it anyway?' n || return 1
            ;;
        other)
            printf 'Something answers at http://%s, but not the Kindle dashboard adapter.\n' "$address"
            echo 'Its port is in the settings of the adapter instance; 8081 is the ioBroker admin.'
            confirm 'Use it anyway?' n || return 1
            ;;
    esac
    case $host in
        *.local)
            if [ -z "$ip" ]; then
                echo 'The Kindle cannot find names that end in .local. Enter the IP address.'
                return 1
            fi
            printf 'The Kindle cannot find names that end in .local, so the IP address %s is used.\n' "$ip"
            address=$ip:$port
            ;;
        *[!0-9.]*)
            [ -z "$ip" ] || printf 'If the Kindle cannot find "%s", use %s instead.\n' "$host" "$ip"
            ;;
    esac
    SERVER=http://$address
}

choose_server() {
    while :; do
        printf '\nSearching for ioBroker on port %s ...\n' "$PORT"
        search
        if [ -s "$TMP/found" ]; then
            default=$SERVER
            listed "$default" "$TMP/found" || default=$(sed -n 1p "$TMP/found")
            choose 'ioBroker, number or other address' "$TMP/found" "$default"
        else
            echo 'Not found. The search needs the adapter in a version that came with this script or later, so update it first.'
            [ "$(uname)" != Darwin ] || echo 'If macOS asks whether the terminal may access the local network, allow it and search again.'
            if [ -n "$SERVER" ]; then
                ask 'Address of ioBroker, name or IP' "$SERVER"
            else
                ask 'Address of ioBroker, name or IP (Enter = search again)'
            fi
        fi
        [ -z "$answer" ] || ! use_server "$answer" || break
    done
    if [ -n "$DASHBOARD" ] && [ -s "$TMP/names" ] && ! listed "$DASHBOARD" "$TMP/names"; then
        printf 'There is no dashboard "%s" on this ioBroker.\n' "$DASHBOARD"
        choose_dashboard
    fi
}

choose_dashboard() {
    while :; do
        echo
        if [ -z "$SERVER" ]; then
            kind=none
            : > "$TMP/names"
        else
            probe "$SERVER"
        fi
        if [ -s "$TMP/names" ]; then
            default=$DASHBOARD
            listed "$default" "$TMP/names" || default=$(sed -n 1p "$TMP/names")
            if choose 'Dashboard, number' "$TMP/names" "$default"; then
                break
            fi
            printf 'There is no dashboard "%s".\n' "$answer"
            continue
        fi
        case $kind in
            adapter) echo 'There is no dashboard yet. Create one in the ioBroker admin, tab "Kindle Dashboard".' ;;
            old) echo 'This adapter is too old to list its dashboards. Update it, or type the name.' ;;
            *) echo 'The adapter does not answer, so the dashboards cannot be listed.' ;;
        esac
        if [ -n "$DASHBOARD" ]; then
            ask 'Name of the dashboard' "$DASHBOARD"
        else
            ask 'Name of the dashboard (Enter = look again)'
        fi
        case $answer in
            '') ;;
            *[\ /?#%]*) echo 'A name has only letters, digits, _ and -' ;;
            *) break ;;
        esac
    done
    DASHBOARD=$answer
}

choose_device() {
    printf '\nWith several Kindles, each needs a name of its own.\n'
    ask 'Device name' "$DEVICE"
    DEVICE=$answer
}

# --- Kindle -----------------------------------------------------------------------------------------------------------

is_kindle() { [ -d "$1/documents" ] && [ -d "$1/extensions" ]; }

find_kindle() {
    KINDLE=$1
    while [ -z "$KINDLE" ] || ! is_kindle "$KINDLE"; do
        if [ -n "$KINDLE" ]; then
            if [ -d "$KINDLE/documents" ]; then
                printf 'No folder "extensions" in %s. Install KUAL on the Kindle first.\n' "$KINDLE"
            else
                printf 'Not a Kindle: %s\n' "$KINDLE"
            fi
        fi
        for drive in "$KD_ROOT"/Volumes/* "$KD_ROOT"/media/* "$KD_ROOT"/media/*/* "$KD_ROOT"/run/media/*/* "$KD_ROOT"/mnt/*; do
            if is_kindle "$drive"; then printf '%s\n' "$drive"; fi
        done > "$TMP/drives"
        case $(awk 'END { print NR }' "$TMP/drives") in
            0)
                echo 'No Kindle found. Stop the dashboard on it (hold a finger on the screen for five seconds) and connect it by USB.'
                echo 'It needs the launcher KUAL, which uses the folder "extensions".'
                ask 'Enter = look again, or type the folder of the Kindle'
                ;;
            1) answer=$(cat "$TMP/drives") ;;
            *) choose 'Which Kindle, number' "$TMP/drives" "$(sed -n 1p "$TMP/drives")" ;;
        esac
        KINDLE=$answer
    done
    CONF=$KINDLE/kindledashboard.conf
    TARGET=$KINDLE/extensions/kindledashboard
}

program_files() { (cd "$PROGRAM" && find . -type f ! -name '.*') > "$TMP/files"; }

program_state() {
    if [ ! -f "$TARGET/bin/kindled" ]; then
        echo 'not installed'
    elif [ ! -d "$PROGRAM" ]; then
        echo 'installed'
    else
        program_files
        while IFS= read -r file; do
            cmp -s "$PROGRAM/$file" "$TARGET/$file" || { echo 'other version, 4 = update'; return; }
        done < "$TMP/files"
        echo 'up to date'
    fi
}

# Only writes the files of the program; the log and other extensions stay.
copy_program() {
    if [ ! -f "$PROGRAM/bin/kindled" ]; then
        printf '\nThe folder "kindledashboard" is missing next to this script. Unpack the whole ZIP file and start the script there.\n'
        return 1
    fi
    printf '\nCopying the program ...\n'
    program_files
    while IFS= read -r file; do
        to=$TARGET/$file
        # cat instead of cp: leaves the download mark of macOS behind.
        if ! { mkdir -p "$(dirname "$to")" && cat "$PROGRAM/$file" > "$to.new" && mv -f "$to.new" "$to"; }; then
            printf 'Could not write %s\n' "$to"
            return 1
        fi
        case $file in ./bin/*) chmod +x "$to" 2>/dev/null ;; esac
    done < "$TMP/files"
    sync
    echo 'Done.'
}

# --- Settings ---------------------------------------------------------------------------------------------------------

# Splits a line of the file like kindled does (internal/kindled/config.go)
PARSE='
    function trim(s) { gsub(/^[ \t\r]+|[ \t\r]+$/, "", s); return s }
    { at = index($0, "="); key = at && trim($0) !~ /^#/ ? trim(substr($0, 1, at - 1)) : ""; value = trim(substr($0, at + 1)) }'

setting() {
    [ ! -f "$CONF" ] || awk -v wanted="$1" "$PARSE"' key == wanted { found = value } END { print found }' "$CONF"
}

# Replaces the changed settings and keeps every other line.
save() {
    if [ -f "$CONF" ]; then
        cat "$CONF" > "$TMP/old" || return 1
    else
        echo '# Settings of the Kindle dashboard. All of them: extensions/kindledashboard/config.example.conf' > "$TMP/old"
    fi
    KD_1=$SERVER KD_2=$DASHBOARD KD_3=$DEVICE KD_4=${POLL:-60} awk '
        BEGIN {
            count = split("server_url dashboard device_id poll_interval", keys, " ")
            for (i = 1; i <= count; i++) wanted[keys[i]] = ENVIRON["KD_" i]
        }'"$PARSE"'
        !(key in wanted) { print; next }
        seen[key]++ { next }
        value == wanted[key] { print; next }
        { print key "=" wanted[key] (/\r$/ ? "\r" : "") }
        END { for (i = 1; i <= count; i++) if (!(keys[i] in seen)) print keys[i] "=" wanted[keys[i]] }
    ' "$TMP/old" > "$TMP/new" || return 1
    cat "$TMP/new" > "$CONF.new" && mv -f "$CONF.new" "$CONF" && sync
}

# --- Start ------------------------------------------------------------------------------------------------------------

command -v curl > /dev/null || { echo 'This script needs curl.'; exit 1; }

find_kindle "$1"
SERVER=$(setting server_url)
SERVER=${SERVER%/}
DASHBOARD=$(setting dashboard)
DEVICE=$(setting device_id)
DEVICE=${DEVICE:-kindle}
POLL=$(setting poll_interval)

if [ ! -f "$CONF" ]; then
    printf 'Kindle: %s\n' "$KINDLE"
    choose_server
    choose_dashboard
    choose_device
    [ "$(program_state)" = 'up to date' ] || ! confirm 'Copy the program to the Kindle?' y || copy_program
fi

while :; do
    printf '\nKindle: %s\n\n' "$KINDLE"
    printf '  1) ioBroker     %s\n' "${SERVER:--}"
    printf '  2) Dashboard    %s\n' "${DASHBOARD:--}"
    printf '  3) Device name  %s\n' "$DEVICE"
    printf '  4) Program      %s\n' "$(program_state)"
    printf '  s) Save and quit\n  q) Quit without saving\n\n'
    ask 'Choice'
    case $answer in
        1) choose_server ;;
        2) choose_dashboard ;;
        3) choose_device ;;
        4) copy_program ;;
        s | S)
            if [ -z "$SERVER" ] || [ -z "$DASHBOARD" ]; then
                echo 'Choose ioBroker (1) and a dashboard (2) first.'
            elif save; then
                break
            else
                printf 'Could not write %s\n' "$CONF"
            fi
            ;;
        q | Q) echo 'Settings not saved.'; exit 0 ;;
    esac
done

printf '\nSaved in %s\n' "$CONF"
[ -f "$TARGET/bin/kindled" ] || echo 'The program is still missing on the Kindle: start this script again and choose 4.'
echo 'Eject the Kindle and unplug it. Then open KUAL, "Kindle Dashboard", "Start dashboard".'
