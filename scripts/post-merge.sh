#!/bin/bash
set -eu
cd dot
npm ci --ignore-scripts --no-audit --no-fund
