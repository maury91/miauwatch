# Running Miauwatch with fewer containers

Both options serve the web app at [http://127.0.0.1:3000](http://127.0.0.1:3000). Complete the first-run wizard there. Source searches and downloads retain their VPN checks.

## Two Docker images

The compact images compile the application code ahead of time with Bun 1.5. Docker keeps the source layout, migrations and native libraries alongside the executables. Bunqueue still runs under Bun. Development and the split deployment keep their existing startup commands.

From a checkout, build and start just the two Miauwatch containers with Docker Compose 2.24.4 or newer.

```sh
docker compose -f docker-compose.yml -f docker-compose.compact.yml up -d --build miauwatch
```

- **miauwatch-app** runs the backend, catalog and lists together. Bunqueue runs as a child process on loopback.
- **miauwatch-network-services** runs source search and media loading. Add the [VPN overlay](docker-setup.md#using-a-vpn) last to route both through Gluetun. The backend and catalog stay outside the tunnel.

```sh
docker compose -f docker-compose.yml -f docker-compose.compact.yml -f docker-compose.vpn.yml up -d --build miauwatch
```

Once a release includes the compact images, download `docker-compose.yml` and `docker-compose.compact.yml` from that release and use the following command to pull the published images. CI builds them for Linux ARM64 and AMD64.

```sh
docker compose -f docker-compose.yml -f docker-compose.compact.yml up -d --no-build --pull always miauwatch
```

Use the same Compose project name, data volumes and downloads directory when switching layouts. Back up the data and stop the previous stack first with its original Compose files and `down` without `-v`. Two stacks must never write the same databases. Run the same command with the compact files to stop this layout before switching back. Keep the existing service token and list encryption key. The compact overlay includes its build definitions and replaces the split services. Leave out the build and all-in-one overlays. Rebuild locally to update.

Service addresses saved in Miauwatch's settings override the ones in the Compose files, so they can still name containers the new layout doesn't run. After stopping the old stack and before starting the new one, clear them with the command below. Give it the same `-p` and `-f` options you stopped the old stack with, so that it opens the same data volume. The Compose values then apply.

```sh
docker compose -f docker-compose.yml run --rm --no-deps --entrypoint bun miauwatch -e "const fs = require('fs'), file = '/usr/src/app/data/config.json', config = JSON.parse(fs.readFileSync(file, 'utf8')); for (const key in config) if (key.endsWith('_SERVICE_URL')) { console.log('Cleared', key, config[key]); delete config[key]; } fs.writeFileSync(file + '.tmp', JSON.stringify(config, null, 2), { mode: 0o600 }); fs.renameSync(file + '.tmp', file);"
```

The command prints what it clears, and nothing if no address was saved. If one of them is a service you run elsewhere, enter it again in the settings.

## Standalone executable

Build on the target machine with Bun 1.5.0, Node 22, npm, Bash, curl, tar, gzip and XZ support. The build downloads and checks the pinned Bunqueue source archive. A native macOS arm64 build has been tested.

```sh
bun install --frozen-lockfile
npm run build:app
./dist/miauwatch
```

To check a build, run `scripts/app/smoke.sh`. It starts the executable on a temporary data directory, kills it, restarts it and stops it. CI does the same on Linux x64.

The executable includes Bun, the UI, backend, all four services and Bunqueue. It runs in the foreground: open the web app to finish the setup. Stop it with Ctrl+C. The first run creates `~/.miauwatch` for settings, databases and downloads. Set `DATA_DIR` before launch to choose another location. Keep this directory when replacing the executable. Use a single running instance per directory. The internal ports below must be free, including port 3001 used by the Docker E2E image fixture.

The UI listens on loopback by default. Ports 3001–3004 and 6789–6790 are used on loopback for internal services and the broker. All traffic uses the host network, so use a system VPN if needed. Choose Docker for separate VPN routing.

Bun compiles a launcher that unpacks a private temporary workspace at each start and removes it on exit. A workspace left by a killed launcher is removed at the next start, unless its app is still running. Closing the terminal stops Miauwatch, even with its output redirected to a file. To keep it running, start it with `nohup`. TypeORM decorators, native modules, models and migration files run from that workspace. This uses Bun's regular runtime for application code. The host needs space for the extracted files.

At startup, Miauwatch looks for the programs it doesn't include and shows the command that installs any missing ones with Homebrew, MacPorts, APT, DNF, Pacman or Zypper. In a terminal it offers to run that command. Without a terminal, for example as a service, it only prints it.

| Program              | Used for                                                                 |
| -------------------- | ------------------------------------------------------------------------ |
| tar, and xz on Linux | Unpacking Miauwatch. It can't start without them                         |
| FFmpeg and ffprobe   | Converting audio and video, reading tracks and subtitles                 |
| Git                  | Source providers from a repository                                       |
| mpv                  | Faster previews while seeking. Miauwatch uses FFmpeg for them without it |

If no administrator can sign in, `./dist/miauwatch reset-password <email>` prints a link to choose a new password. Run it on the same machine and with the same `DATA_DIR`; Miauwatch can keep running.

On Fedora the command installs `ffmpeg-free`, which supports fewer formats. For the full FFmpeg, use [RPM Fusion](https://rpmfusion.org).

## How local calls work

The backend always uses the broker the host started, even if the saved settings name another one. Hosted services check the environment's `SERVICE_TOKEN`; a saved token applies to remote services only. Diagnostics count hosted services in the backend's memory and CPU.

The host loads each service factory from its workspace package. Management, status events and signed URLs use the existing connection. Calls, streams and open byte responses use the contract's in-process transport when the connected URL matches a hosted service. Changing to a remote endpoint restores the network transport. Treat local inputs and results as immutable because both sides share the same objects.
