#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."
name="AI Video Cataloger Native"
bundle="build/$name.app"

swift build --configuration release --product AVCApp
products="$(swift build --configuration release --show-bin-path)"

rm -rf "$bundle"
mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
cp "$products/AVCApp" "$bundle/Contents/MacOS/AVCApp"
cp -R "$products/AVCNative_AVCApp.bundle" "$bundle/Contents/Resources/"
cp ../build/icon.icns "$bundle/Contents/Resources/icon.icns"

cat > "$bundle/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key><string>en</string>
    <key>CFBundleLocalizations</key><array><string>en</string><string>pl</string></array>
    <key>CFBundleIdentifier</key><string>com.ai-video-cataloger.native-preview</string>
    <key>CFBundleName</key><string>$name</string>
    <key>CFBundleExecutable</key><string>AVCApp</string>
    <key>CFBundleIconFile</key><string>icon</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>0.0.0</string>
    <key>CFBundleVersion</key><string>0</string>
    <key>LSMinimumSystemVersion</key><string>15.0</string>
    <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

codesign --force --sign - "$bundle"
echo "$PWD/$bundle"
