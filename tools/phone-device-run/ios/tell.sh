#!/bin/bash
# tell.sh <launch | activate | kill | home | tree | btree | tap WORDS | btap WORDS | type TEXT | wait WORDS | up | quit | shot FILE>
# btree and btap are for the system's own dialogs.
[ -n "$DRIVER_DIR" ] && [ -n "$SIMULATOR" ] || { echo 'Set DRIVER_DIR and SIMULATOR (its ID)'; exit 1; }
K=$DRIVER_DIR; U=$SIMULATOR
[ "$1" = shot ] && { xcrun simctl io $U screenshot "$2" >/dev/null 2>&1; exit; }
rm -f $K/done; printf '%s' "$*" > $K/do.t; mv $K/do.t $K/do
for i in $(seq 1 600); do [ -f $K/done ] && break; sleep 0.1; done
case $1 in tree|btree) grep -oE "^ *[A-Za-z]+, .*(label|value|placeholderValue): .*" $K/done | sed -E 's/0x[0-9a-f]+, //; s/^ +//' | cut -c1-260;; *) cat $K/done; echo;; esac
