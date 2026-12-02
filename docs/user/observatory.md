# Observatory

Connect one or more telescope PCs running [N.I.N.A.](https://nighttime-imaging.eu/) as T3 Code environments so AI agents and every connected T3 client (desktop, browser, and mobile) can inspect the rig, stream an optional pier camera, plan sessions, and run imaging sequences.

## Install on the telescope PC

Each telescope rig runs a T3 Code environment server directly on the Windows PC connected to your mount and cameras. Run the setup script in PowerShell on the rig PC:

```powershell
irm https://raw.githubusercontent.com/rbrick/t3l3sc0p3/observatory/scripts/install-observatory.ps1 -OutFile install-observatory.ps1
powershell -ExecutionPolicy Bypass -File .\install-observatory.ps1
```

The installer:

- Stores server data in `%USERPROFILE%\.t3-observatory` and listens on port `3780` (`--lan`), leaving any regular T3 Code installation untouched.
- Registers a Windows logon scheduled task (`T3 Observatory`) so the server starts automatically when you sign in (pass `-NoAutoStart` to run `start-observatory.cmd` manually instead).
- Prints a one-time pairing link at the end so you can connect from your laptop, phone, or web client.

Re-run `.\install-observatory.ps1` at any time to pull updates and rebuild. If you need another pairing link later, run:

```powershell
& "$env:LOCALAPPDATA\vite-plus\bin\node.exe" "$HOME\t3l3sc0p3\apps\server\dist\bin.mjs" pair --base-dir "$HOME\.t3-observatory"
```

## Enable NINA's Advanced API plugin

1. Open NINA on the telescope PC and open **Plugins**.
2. Install the **Advanced API** plugin, version **2.2.6 or newer** (2.2.6 or newer is required for loading sequences), and enable it.
3. Confirm the plugin port (default `1888`).

## Connect T3 to NINA

Open the paired client and go to **Settings → Devices → Telescope** for the rig environment:

1. Turn on **Control with NINA**.
2. Under **NINA location**, click **Find** to locate `NINA.exe` automatically, or paste the path manually. Leave it empty if you only want T3 to connect to an already-running NINA.
3. Leave **Start NINA automatically** on if agents or sequence commands should launch NINA when it is closed.
4. Match **Advanced API port** to NINA's plugin port (default `1888`).

## Optional pier camera

You can watch a camera pointed at the mount alongside rig status in T3:

- **USB or ZWO ASI camera**: Use **Pier camera device** in **Settings → Devices → Telescope** to pick a camera attached to the telescope PC. T3 manages the bundled `astrocam-rtsp` streaming server locally (`rtsp://127.0.0.1:8554/piercam`) and relays H.264 video to your connected clients without exposing the RTSP port directly.
- **ZWO SDK**: The installer copies `ASICamera2.dll` from NINA's folder alongside `astrocam-rtsp.exe` when found; otherwise set **Camera SDK location** under **Advanced camera settings**. Use a dedicated camera that NINA and PHD2 are not holding open.
- **External RTSP camera**: Enter any `rtsp://` address under **Pier camera** instead of using the local streaming server.

## Plan and run sequences

Once NINA is configured, each rig appears in the sidebar, command palette (**Open telescope panel**, **Go to rig: …**), the **Observatory** view, and the **Telescope** right-hand panel beside a chat:

- **Create or edit sequences by hand**: In **Observatory**, the **Telescope** panel, or **Settings → Devices → Telescope**, click **New** (or edit an existing row) to set the sequence name, target coordinates (RA/Dec and optional position angle), exposure rows (filter wheel names populate automatically when NINA is connected), camera cooling, dithering, autofocus, plate-solve centering, and optional startup/teardown steps.
- **Manual device controls**: While NINA is online, expand **Manual controls** (and individual devices) in **Observatory**, the **Telescope** panel, or **Settings → Devices → Telescope** to connect or disconnect devices, home/park/unpark or toggle tracking on the mount, take a test exposure or cool/warm the camera, switch filters, open or close a flat panel cover and adjust its light, run autofocus or step the focuser, and start/stop guiding or a dome.
- **Frame queue and history**: Captured frames render into downscaled previews sequentially on the host without blocking NINA or the UI; browse recent frames inline or click **History** to inspect their queue state and revisit earlier exposures.
- **Plan with an agent**: Click **Plan a session** on any rig card to open a chat with your targets and equipment already wired, or talk to an agent with access to the rig's `t3_observatory_*` tools.
- **Load, start, and stop**: Load any saved sequence into NINA and start or stop it directly from T3. When an agent starts driving a rig, T3 marks that thread as the rig's active controller; loading or starting from another chat asks to take over, and **Release control** clears ownership manually.

## Important behavior and safety notes

- **Reading status never opens NINA**: Dashboard refreshes and status polls only report `Offline` when NINA is closed so background polling never re-launches NINA unexpectedly. Use **Start NINA** (with an optional profile choice) or trigger an operating action with auto-start enabled.
- **Teardown does not power off hardware**: Custom or default teardown steps such as `disconnectAll` and `disconnectFlatPanel` disconnect devices cleanly inside NINA and ASCOM; T3 does not cut power to mounts, cameras, or power boxes.
- **Safety monitor checks**: Unattended sequence starts require a connected safety monitor reporting safe conditions. If NINA reports an unsafe state, sequence start is refused.
