# Scale Battery for Decaid

Scale Battery shows your primary scale's battery percentage next to **Weight** on Streamline's **Brew** screen. If another loaded plugin requests the top row (`shot-strip`) when the scale connects, even just for espresso, the indicator appears below **Dose**.

| Battery reading | Example |
| --- | --- |
| 21–100% | 🔋 69% |
| 0–20% | 🪫 12% |
| Scale disconnected or charge unavailable | The indicator disappears and the plugin releases the row. |

## Install via GitHub Release (recommended)

1. In Decaid, open **Plugins → Install plugin → GitHub Release**.
2. Enter the repository name exactly as shown below.

   ```text
   snowsnorry/decaid-de1-scale-battery-plugin
   ```

3. Install the latest stable release of **Scale Battery** and load the plugin if needed.
4. Connect your scale to Decaid and open **Brew** in Streamline. The indicator appears as soon as the scale reports its battery level.

Decaid will check GitHub for new stable releases.

### Manual ZIP installation

Download `scale-battery-<version>.zip` from **Assets** on the [latest release page](https://github.com/snowsnorry/decaid-de1-scale-battery-plugin/releases/latest). In Decaid, open **Plugins → Install plugin → ZIP file** and select the archive without extracting it. ZIP installations require manual updates.

## Compatibility and troubleshooting

Tested on a physical DE1 with an Acaia Lunar scale.

The plugin targets [Decaid 0.9.5](https://github.com/decentespresso/decaid/blob/v0.9.5/doc/Plugins.md) and [Streamline 0.2.45](https://github.com/decentespresso/streamline-js/blob/v0.2.45/docs/plugin-surfaces.md). It also supports other scales whose Decaid driver includes an integer `battery` reading from 0 to 100 in the [primary scale stream](https://github.com/decentespresso/decaid/blob/v0.9.5/lib/src/controllers/scale_controller.dart#L406-L414).

- **No indicator** — Check that the plugin is loaded and the scale is connected. Some scales report weight without reporting battery level.
- **Unexpected position** — After loading or unloading another plugin, reconnect the scale or reload Scale Battery to check the row again. The check includes rows hidden in Streamline settings. If it fails or takes over five seconds, Scale Battery uses **Dose** for this connection. Check **Settings → Skin → Plugin Surfaces** for any overrides to the Dose line.
- **Percentage stays the same** — The [Acaia driver](https://github.com/decentespresso/decaid/blob/v0.9.5/lib/src/models/device/impl/acaia/acaia_scale.dart#L663-L678) updates the charge when it receives a status packet. Weight readings can arrive more often.

## How it works

The plugin uses three Decaid permissions.

| Permission | Purpose |
| --- | --- |
| `network.websocket` | Read the primary scale snapshot and, while displaying the top row, follow `machine/shotState` to show Puck during espresso. |
| `api` | Read the local plugin list and other loaded plugins' `skin` endpoints. Serve the current indicator through `skin`. |
| `emit` | Ask Streamline to refresh when the visible readings or placement change. |

Scale Battery checks for conflicts once when the primary scale connects, including when the plugin starts with a scale already connected. It keeps that position until the scale disconnects or the plugin reloads. Changes in weight or charge do not trigger another check. The top row uses Streamline's built-in readings and Weight tap handler. Streamline controls the styling and may shrink the row to fit.

Decaid handles Bluetooth. Scale Battery sends no commands to the machine or the scale. If the scale socket closes, the plugin clears the indicator and retries with a delay that grows from 1 to 30 seconds.

## Build and test

Use Node.js 22 or later and the `zip` command. No npm dependencies are required.

```sh
npm test
npm run build
```

The build produces `dist/scale-battery-<version>.zip` containing `manifest.json`, `plugin.js` and `LICENSE`.

The tests simulate Decaid and scale readings. To verify placement with Streamline's own parser, run the tests with a trusted checkout of Streamline 0.2.45.

```sh
STREAMLINE_SURFACES_JS=/path/to/streamline-js/src/modules/plugin-surfaces.js npm test
```

## License

Scale Battery is licensed under the [GNU General Public License](LICENSE), version 3 or any later version (`GPL-3.0-or-later`).
