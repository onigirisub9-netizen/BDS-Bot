#!/bin/bash
# 見本のプラグインを作る: bash servers/nukkit/example-plugin/build.sh -> build/HelloPlugin.jar
set -e
cd "$(dirname "$0")"
rm -rf build && mkdir -p build/classes
javac --release 17 -encoding UTF-8 -cp ../build/bds-nukkit.jar -d build/classes $(find src -name '*.java')
cp plugin.yml build/classes/
jar cf build/HelloPlugin.jar -C build/classes .
echo "できました: $(pwd)/build/HelloPlugin.jar"
