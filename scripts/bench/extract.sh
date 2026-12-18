#!/bin/bash
# Extract one repo with CodeGraph.exe --publish --out. Usage: extract.sh <name> <product> <source> <sln> <repo-dir>
# Writes bench/<name>-graph.json, bench/<name>-extract.log and bench/<name>-extract.time (wall seconds, peak RSS not measured).
EXE="${CODEGRAPH_EXE:?set CODEGRAPH_EXE}"
B="${BENCH_DIR:?set BENCH_DIR to the folder with the clones}"
name=$1; product=$2; source=$3; sln=$4; dir=$5
cd "$dir"
s=$(date +%s)
"$EXE" --publish --solution "$sln" --product "$product" --source "$source" --out "$B/$name-graph.json" --commits 300 > "$B/$name-extract.log" 2>&1
code=$?
e=$(date +%s)
echo "exit=$code seconds=$((e-s))" > "$B/$name-extract.time"
