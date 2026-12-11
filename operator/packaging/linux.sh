#!/usr/bin/env bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"
version=$(sed -n 's/^version = "\([^"]*\)"$/\1/p' operator/Cargo.toml)
arch=$(dpkg --print-architecture)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
pkg="$out/pkg"
bin="$pkg/usr/lib/spareloom-operator"
mkdir -p "$bin" "$pkg/DEBIAN" "$pkg/usr/share/applications" "$pkg/usr/share/icons/hicolor/128x128/apps" dist
cargo build --manifest-path operator/Cargo.toml --release
python3 -m PyInstaller --onefile --name spareloom-worker --noconfirm --distpath "$bin" \
  --workpath "$out/build" --specpath "$out" agent/desktop.py
install -m 755 operator/target/release/spareloom-operator "$bin/"
install -m 644 operator/icons/icon.png "$pkg/usr/share/icons/hicolor/128x128/apps/spareloom-operator.png"
cat > "$pkg/usr/share/applications/spareloom-operator.desktop" <<'DESKTOP'
[Desktop Entry]
Name=Spareloom Operator
Comment=Share a local Ollama model with the Spareloom pilot
Exec=/usr/lib/spareloom-operator/spareloom-operator
Icon=spareloom-operator
Terminal=false
Type=Application
Categories=Network;
DESKTOP
cat > "$pkg/DEBIAN/control" <<CONTROL
Package: spareloom-operator
Version: $version
Architecture: $arch
Maintainer: Spareloom Project <noreply@github.com>
Depends: libwebkit2gtk-4.1-0, libgtk-3-0, libc6, ca-certificates
Description: Desktop operator for the Spareloom inference pilot
CONTROL
dpkg-deb --root-owner-group --build "$pkg" "dist/spareloom-operator_${version}_${arch}.deb"
