#!/bin/sh
set -eu

destination="${TARGET_BUILD_DIR:?}/${UNLOCALIZED_RESOURCES_FOLDER_PATH:?}/BLE2WiFiListener.json"
source="${HOME:?}/Library/Application Support/BLE2WiFi/xcode-listener.json"

if [ "$CONFIGURATION" = Debug ] && [ "${ACTION:-build}" = build ] && [ -r "$source" ]; then
    # Copy once so a concurrent listener restart cannot split the address and token.
    umask 077
    temporary=$(/usr/bin/mktemp "${destination}.XXXXXXXX")
    trap '/bin/rm -f "$temporary"' EXIT
    if /bin/cat "$source" > "$temporary" &&
       pid=$(/usr/bin/plutil -extract pid raw -expect integer "$temporary" 2>/dev/null) &&
       [ "$pid" -gt 0 ] && kill -0 "$pid" 2>/dev/null; then
        if ! /usr/bin/cmp -s "$temporary" "$destination"; then
            /bin/mv -f "$temporary" "$destination"
        fi
        exit 0
    fi
fi

# Keep incremental builds from reusing the previous listener after it stops.
/bin/rm -f "$destination"
