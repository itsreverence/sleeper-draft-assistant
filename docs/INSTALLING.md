# Installing on Windows

Sleeper Draft Assistant is distributed as an unsigned Windows app. Install only artifacts published from this repository's GitHub Releases page.

## Choose an artifact

- **Setup EXE:** normal per-user installation with Start menu and optional desktop shortcuts.
- **Portable EXE:** runs without installation, but still stores application data in the current Windows profile.
- **ZIP:** unpack and run the included executable.

The release workflow builds all three artifacts on GitHub's Windows runner from the tagged commit. `SHA256SUMS.txt` is generated in the same job and attached to the release.

## Verify the download

Download the artifact and `SHA256SUMS.txt` from the same release. In PowerShell:

```powershell
Get-FileHash ".\downloaded-artifact.exe" -Algorithm SHA256
```

Compare the result with the corresponding entry in `SHA256SUMS.txt`. Do not run the file if the values differ.

## Unsigned build warning

Windows SmartScreen may warn that the publisher is unknown because builds are not code-signed. Continue only when:

1. the file came from this repository's Releases page;
2. its SHA-256 checksum matches; and
3. the release tag and notes are the version you intended to install.

## Third-party notices

The app includes `resources\THIRD_PARTY_NOTICES.txt` beside `resources\app.asar`.
For a Setup installation, open the installation directory from the app shortcut's
**Open file location** command, then open `resources`. For a ZIP, use the
`resources` folder in the extracted directory. The portable EXE extracts this
file with its other resources into its temporary application directory while
running; use the ZIP from the same release for a persistent readable copy.
Electron and Chromium notices ship separately as `LICENSE.electron.txt` and
`LICENSES.chromium.html` beside the executable.

## Local data

Installed and portable builds normally keep their database under:

```text
%APPDATA%\Sleeper Draft Assistant\data
```

This may contain settings, Sleeper identifiers, imported rankings and projections, and recommendation history. The remembered Sleeper username and similar renderer convenience preferences live elsewhere beneath `%APPDATA%\Sleeper Draft Assistant`. The default uninstaller retains both locations, including settings and the database. Remove them separately to erase local data.

**Local data** in Settings can clear ranking imports, weekly projections, or recommendation history independently. **Delete all local app data** resets settings and stored app data after typed confirmation, then returns to the connection screen without requiring an app restart. The app reports success only after the local database replacement completes; a failed reset retains the prior usable database and invalidates AI work that began before the attempt.

For manual removal of substantive records, close Sleeper Draft Assistant completely and delete its `data` directory. Delete the entire `%APPDATA%\Sleeper Draft Assistant` directory when you also want to remove renderer convenience preferences. Back up the entire application-data directory for a complete local backup; a `data`-only backup preserves the database but may require re-entering the Sleeper username after restoration.

## Updating and rollback

Before installing a newer version, close the app and back up the entire `%APPDATA%\Sleeper Draft Assistant` directory. Install the new version over the existing per-user installation or replace the portable files.

Windows CI checks a clean candidate first run and a checksum-checked upgrade from the highest published semantic version, including prereleases. Tag builds exclude their own version. It seeds synthetic imports, saved guidance, settings, and history through the installed API and checks that they survive. It also checks redaction and API clear/reset persistence for seeded rankings, season projections, ADP, guidance, and decision snapshots. ROS rankings, weekly projections, and AI draft plans require the documented real-desktop reset pass. A real Windows desktop smoke still gates distribution; CI does not prove live Sleeper, native imports, Codex, SmartScreen, or backup restoration.

Database changes between versions may not be backward compatible. To roll back:

1. close the current version;
2. restore the application-data backup created before the update; and
3. install or run the earlier artifact from its original GitHub release.

Never restore a database backup while either version of the app is running.

Releases before Claude Code support reject a saved `claude-code` Assistant provider at startup, and releases before Antigravity support reject a saved `antigravity` provider the same way. Restoring the pre-update backup avoids this. Without a backup, select Codex or disable the Assistant in Settings before closing the newer version.

The app validates both the database schema and each persisted settings/import/history record during startup. Supported prerelease records migrate in place. If the app reports that local data uses an unsupported version, install the matching newer release rather than repeatedly retrying. If it reports incompatible stored data, preserve a backup for diagnosis, then use **Delete all local app data** or close the app and remove the `data` directory. These errors do not include the rejected record contents.
