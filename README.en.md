# BDS Bot

[![CI](https://github.com/onigirisub9-netizen/BDS-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/onigirisub9-netizen/BDS-Bot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/onigirisub9-netizen/BDS-Bot)](https://github.com/onigirisub9-netizen/BDS-Bot/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/jkxAbYFhUh)

English | [日本語](README.md)

🌐 **Website:** https://onigirisub9-netizen.github.io/BDS-Bot/ (downloads, requests, bug reports, comments)

A **bot** for Minecraft Bedrock Edition and a **home-made server**, packaged as one app.
Bedrock and Java Edition players can play together on the server, and it supports add-ons, mods and scripts.
Everything is written in JavaScript (Node.js) and runs on Android, iPhone, iPad, Mac, Windows, Linux and Termux.

<p align="center">
  <img src=".github/images/iphone.png" alt="iPhone" height="420">
  <img src=".github/images/ipad.png" alt="iPad" height="420">
</p>
<p align="center"><img src=".github/images/mac-server.png" alt="Server page (Mac, dark mode)" width="820"></p>

## Features
### Bot
- Joins with a Microsoft account: LAN worlds, friends' worlds, Realms, your own BDS
- Walks, path-finds, mines, builds, fights and does survival chores
- Controlled with in-game commands (`!come`, `!pvp <name>`, `!pvplevel hard @p` …)
- Builds shapes for you: `!shape sphere glass 5 hollow` (line, wall, floor, cube, circle, cylinder, sphere, dome, pyramid, cone, slope)
  - Mix blocks `stone,andesite*2`, repeat with `x3` (`x3up`, `x3front`, `gap2`), `mirror` to the other side, and `!shape undo` to remove the last shape
- Gets items for you: `!get iron_pickaxe`, `!get bucket 2`. The bot works out the order itself (chop, mine, smelt, craft) for about 420 items
- In free mode (`!mode auto`) it picks its own next goals after iron gear: water bucket, bow and arrows, flint and steel
- Water-bucket landing: when it falls from a height with a water bucket, it places the water, lands safely and picks it up again
- Web panel to run many bots at once, in Japanese, English, Simplified Chinese and Korean
- 🛡️ File protection (the "🛡️ File protection" page): on-device only — encrypt files (AES-256-GCM), reversibly obfuscate JavaScript / Python, compact JSON, protect chosen files inside a ZIP. Built from the author's own tool, AegisGuard (玄盾)

### Home-made server (`mcserver/`)
- Written from scratch: no BDS and no Java server needed
- Bedrock 1.26.60–1.26.70 and Java 26.1 / 26.3 players share one world (own translation layer, no Geyser)
- 88 mob types with Java-style AI and path-finding, hunger and food, combat, chests, crafting
- Bedrock add-ons (`.mcpack`, `.mcaddon`), Script API, and `.js` plugins
- BDS-style server-authoritative movement checks
- World backups (on demand and once a day) with restore, plain-language crash reasons and automatic restart
- On Android, a notification when the phone gets hot or the battery runs low while bots or the server are running

### ☕ Java Edition server (the real one, "☕ Java server" in the web panel)
- Install and run real Vanilla, Paper, Fabric, Quilt, Forge and NeoForge servers from an Android phone or a PC (Minecraft 1.18 and later releases)
- Add mods (plugins for Paper) as .jar files, turn them on/off, remove them; warns about missing dependencies and mods for another loader or game version
- Several worlds, a console with common commands, online players, server.properties settings, daily backups with restore
- Plain-language crash reasons (mod conflicts, port in use, memory) and automatic restart after 10 seconds (up to 3 times in 10 minutes; not when mods break the startup)
- On Android it runs Termux's OpenJDK through `/system/bin/linker64`, the same way as PocketCube Server. Java and the server are downloaded from the official sources the first time you prepare a world (a few hundred MB). On a PC it uses the installed Java
- You read and accept the Minecraft EULA yourself in the panel; the app never accepts it for you
- Players need a legitimate copy of Minecraft: Java Edition and the same mods
- 🌐 Play from outside your home (playit.gg): no router setup needed. "Prepare" installs the playit agent; "Link account" opens playit.gg, where you log in and approve it yourself. Create a "Minecraft Java" tunnel (local port 25565) on playit.gg and the public address appears in the panel. It can also start together with the server (same approach as PocketCube Server)

### Also included
- Own implementations of Nukkit, Nukkit-MOT (Java) and PMMP (PHP)
- An add-on version of the bot (`addon/`)

### Adaptive UI
| Device | Layout |
|---|---|
| iPhone, Android | One column, tab bar at the bottom |
| Unfolded foldables, iPad Split View | Two columns, slim side rail |
| iPad, Mac, PC | Sidebar, bots in the middle, everything else on the right. `⌘1` / `⌘2` on Mac |

## Download
Get the latest build from [Releases](https://github.com/onigirisub9-netizen/BDS-Bot/releases/latest).

| File | Platform | How to install |
|---|---|---|
| `bds-bot.apk` | Android 8+ | Open it (allow unknown sources) |
| `bds-bot.ipa` | iPhone, iPad (iOS 14+), Apple-silicon Mac | Unsigned; sign it with ESign, Sideloadly or similar |
| `bds-bot-windows.zip` | Windows 10/11 x64 | Extract and run `BDS-Bot.exe` |
| `bds-bot-linux-x64.tar.gz`, `bds-bot-linux-arm64.tar.gz` | Linux | Extract and run `./start.sh` |
| `bds-bot-termux.tar.gz` | Termux on Android | See [README-termux.md](README-termux.md) |
| `SHA256SUMS.txt` | Checksums | `sha256sum -c SHA256SUMS.txt` |

## Quick start
1. Open the app to get the web panel (on a PC: http://127.0.0.1:8080).
2. Under "Add a bot", enter a name and pick a destination, then press "Add".
3. Press "Start". The first time, a Microsoft sign-in code appears; enter it at microsoft.com/link (a separate account for the bot is recommended).
4. For the home-made server, open "🖥️ Server" and press ▶ Start. Bedrock players add this device's IP with port 19132; Java players use IP:25565.

## Run from source
Requires Node.js 20 or newer.

```sh
git clone https://github.com/onigirisub9-netizen/BDS-Bot.git
cd BDS-Bot
npm ci
node web.js                     # web panel (http://127.0.0.1:8080)
BOT_NAME=Bot node bot.js        # run a single bot
node mcserver                   # home-made server
npm test                        # tests
```

- Example config: `bot.conf.example`
- Code layout: [ARCHITECTURE.md](ARCHITECTURE.md) (Japanese)
- Server and plugin guide: [mcserver/README.md](mcserver/README.md) (Japanese)
- Packaging: `android/build.sh`, `windows/build.sh`, `linux/build.sh`, `termux/build.sh`, or all at once with `tools/release.sh`. The IPA is built by GitHub Actions (`.github/workflows/ios.yml`).

## Contributing and support
- Bugs and ideas: [Issues](https://github.com/onigirisub9-netizen/BDS-Bot/issues)
- Code: pull requests welcome, see [CONTRIBUTING.md](CONTRIBUTING.md)
- Security: [SECURITY.md](SECURITY.md)
- Discord: https://discord.gg/jkxAbYFhUh
- YouTube: https://youtube.com/@bzmwy_233
- Maintainer: bzmwy_233

## Disclaimer
This is an unofficial tool, not affiliated with Minecraft, Mojang or Microsoft.
Follow the rules of any server you join; breaking a public server's rules can get you banned.

## License
MIT ([LICENSE](LICENSE)). Third-party code and data keep their own licenses ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
