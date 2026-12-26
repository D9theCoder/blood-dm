#!/bin/bash
# linux.sh chromium|firefox PROGRAM: the real browser, the real extension, the real app
kind=$1; program=$2
export VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json LAB_APP_FOLDER=$HOME/Downloads
mkdir -p "$HOME/Downloads"
Xvfb :77 -screen 0 1400x900x24 & sleep 2; export DISPLAY=:77; openbox & sleep 1
python3 ui-check/browser/start_linux.py off
import -window root before-$kind.png
timeout 400 node ui-check/browser/run.mjs $kind "$program" "$HOME/.local/lib/blood-dm/extension/$kind" out-$kind real
python3 ui-check/browser/start_linux.py list > out-$kind/app-list.txt
# Now with the question, and somebody who presses Enter.
python3 ui-check/browser/start_linux.py on
(timeout 100 node ui-check/browser/run.mjs $kind "$program" "$HOME/.local/lib/blood-dm/extension/$kind" out-$kind-ask real dl-a_ini,blob > ask.txt 2>&1) &
for i in $(seq 60); do
  sleep 0.5
  w=$(xdotool search --onlyvisible --name '^Download file$' | head -1)
  if [ -n "$w" ]; then sleep 0.7; import -window root ask-$kind-$i.png; xprop -id $w _NET_WM_STATE; xprop -root _NET_ACTIVE_WINDOW; echo prompt $w; xdotool key Return; sleep 1; fi
done
wait $!; cat ask.txt; cat out-$kind-ask/results.txt
kill %1 %2; pkill -x blood-dm; true
