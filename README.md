# Scale Battery for Decaid

Scale Battery shows the charge of your primary coffee scale directly below the **Dose** label on Streamline's **Brew** screen. The indicator leaves the dose controls free to use.

| Battery reading | What you see |
| --- | --- |
| 21–100% | 🔋 85% |
| 0–20% | 🪫 12% |
| Scale disconnected or charge unavailable | The line disappears. |

## Install from GitHub

1. In Decaid, open **Plugins → Install plugin → GitHub Branch**.
2. Enter the repository name and select the `main` branch.

   ```text
   snowsnorry/decaid-de1-scale-battery-plugin
   ```

3. Install **Scale Battery** and load it if needed.
4. Connect your scale to Decaid and open **Brew** in Streamline. The indicator appears as soon as the scale reports its battery level.

Decaid tracks updates to the selected branch. For a fixed snapshot, download [the main branch ZIP](https://github.com/snowsnorry/decaid-de1-scale-battery-plugin/archive/refs/heads/main.zip) and choose **Plugins → Install plugin → ZIP file**. Leave the archive intact.

## Compatibility and troubleshooting

The plugin targets [Decaid 0.9.5](https://github.com/decentespresso/decaid/blob/v0.9.5/doc/Plugins.md) and [Streamline 0.2.45](https://github.com/decentespresso/streamline-js/blob/v0.2.45/docs/plugin-surfaces.md). It works with scales whose Decaid driver includes an integer `battery` reading from 0 to 100 in the [primary scale stream](https://github.com/decentespresso/decaid/blob/v0.9.5/lib/src/controllers/scale_controller.dart#L406-L414).

- **No indicator** — Check that the plugin is loaded and the scale is connected. Some scales report weight without reporting battery level.
- **Unexpected position** — In **Settings → Skin → Plugin Surfaces**, assign Scale Battery to the line under the **Dose** label. Check whether another plugin already uses that line.
- **Percentage stays the same** — The [Acaia driver](https://github.com/decentespresso/decaid/blob/v0.9.5/lib/src/models/device/impl/acaia/acaia_scale.dart#L663-L678) updates the charge when it receives a status packet. Weight readings can arrive more often.

## How it works

The plugin uses three Decaid permissions.

| Permission | Purpose |
| --- | --- |
| `network.websocket` | Listen to `ws://localhost:8080/ws/v1/scale/snapshot` on the Decaid device. |
| `api` | Serve the current indicator to Streamline through the `skin` endpoint. |
| `emit` | Ask Streamline to refresh when the charge changes or the indicator appears or disappears. |

Decaid handles Bluetooth. Scale Battery sends no commands to the machine or the scale. If the socket closes, the plugin clears the indicator and retries with a delay that grows from 1 to 30 seconds.

## Build and test

Use Node.js 22 or later and the `zip` command. No npm dependencies are required.

```sh
npm test
npm run build
```

The build produces `dist/scale-battery-0.1.2.zip` containing `manifest.json`, `plugin.js` and `LICENSE`.

The tests simulate Decaid and scale readings. To verify placement with Streamline's own parser, run the tests with a trusted checkout of Streamline 0.2.45.

```sh
STREAMLINE_SURFACES_JS=/path/to/streamline-js/src/modules/plugin-surfaces.js npm test
```

## License

Scale Battery is licensed under the [GNU General Public License](LICENSE), version 3 or any later version (`GPL-3.0-or-later`).
