#!/bin/sh
# Cloudflare Pages build: copy the public website into ./public.
# The booking service code, notes and repository files are not published.
set -eu
rm -rf public
mkdir public
for f in *; do
  case "$f" in
    booking|public|build.sh|README.md|CNAME|node_modules) continue ;;
  esac
  cp -R "$f" public/
done
cp _headers public/_headers
echo "Built $(find public -type f | wc -l) files into public/"
