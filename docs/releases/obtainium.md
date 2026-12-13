# Obtainium Setup Guide

Use [Obtainium](https://github.com/ImranR98/Obtainium) to track and install verified RunFlow Android APK builds directly from GitHub Releases.

- **Repository URL:** `https://github.com/thies2005/RunFlow`
- **Package ID:** `com.runflow2.app`
- **Repository visibility:** Public (no GitHub token needed unless you hit anonymous API rate limits)
- **APK format:** Single universal `.apk` per release (do not sideload `.aab`, `.json`, or checksum files)
- **Signing certificate (SHA-256):**
  ```text
  539151c5b2faa7d68bde4266a9277a7bd4fda76b091d53998a89585ab85d2094
  ```
  Obtainium displays this after install as:
  ```text
  53:91:51:C5:B2:FA:A7:D6:8B:DE:42:66:A9:27:7A:7B:D4:FD:A7:6B:09:1D:53:99:8A:89:58:5A:B8:5D:20:94
  ```

Both tracks share the same package ID, so only one track can be installed at a time.

---

## Stable Releases (`vX.Y.Z`)

Tracks curated stable releases such as `v1.0.0` (`RunFlow 1.0.0 — Training, activities, and progress`) while excluding the rolling `development` prerelease and the older `Beta.v1.0`–`Beta.v3.0` releases.

Open **Add app**, paste the repository URL, and apply these settings:

| Section | Field | Value |
| :--- | :--- | :--- |
| Top | **App source URL** | `https://github.com/thies2005/RunFlow` |
| Top | **Override source** | `GitHub` |
| Release options | **Include prereleases** | `OFF` |
| Release options | **Include drafts** | `OFF` |
| Release options | **Fallback to older releases** | `ON` |
| Release options | **Filter release titles by regex** | `^RunFlow [0-9]+\.[0-9]+\.[0-9]+` |
| Release options | **Invert regex (Filter release titles by regex)** | `OFF` |
| Release options | **Filter release notes by regex** | *(blank)* |
| Release options | **Invert regex (Filter release notes by regex)** | `OFF` |
| Release options | **Verify the 'latest' tag** | `ON` |
| Release options | **Sort method** | `Release date` |
| Release options | **Use latest asset upload as release date** | `OFF` |
| Release options | **Use release title as version string** | `OFF` |
| Version detection | **Trim version string with RegEx** | *(blank)* |
| Version detection | **Match group to use for "Trim version string..."** | *(blank)* |
| Version detection | **Reconcile version string with version detected from OS** | `ON` |
| Version detection | **Use release date as version string (pseudo-version)** | `OFF` |
| Version detection | **Use app versionCode as OS-detected version** | `OFF` |
| APK selection | **Filter links by regex** | `^RunFlow-[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]+\.apk$` |
| APK selection | **Invert regex (Filter links by regex)** | `OFF` |
| APK selection | **Attempt to filter APKs by CPU architecture if possible** | `OFF` |
| APK selection | **Include ZIP files** | `OFF` |
| APK selection | **Include tarball files (tar.gz, etc.)** | `OFF` |
| Update options | **Refresh app details before download** | `OFF` *(optional)* |
| App options | **Track-only** | `OFF` |
| App options | **App name** | `RunFlow` *(optional)* |
| App options | **Expected signing certificate hashes** | `539151c5b2faa7d68bde4266a9277a7bd4fda76b091d53998a89585ab85d2094` *(optional, recommended)* |

### Copy-Paste Fields (Stable)

**Filter release titles by regex**
```text
^RunFlow [0-9]+\.[0-9]+\.[0-9]+
```

**Filter links by regex**
```text
^RunFlow-[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]+\.apk$
```

---

## Development Build (Rolling `development` Prerelease)

Tracks every verified build pushed to `master`, which updates the single reused prerelease titled `Development build — automatic` (tag `development`).

Open **Add app**, paste the repository URL, and apply these settings:

| Section | Field | Value |
| :--- | :--- | :--- |
| Top | **App source URL** | `https://github.com/thies2005/RunFlow` |
| Top | **Override source** | `GitHub` |
| Release options | **Include prereleases** | `ON` |
| Release options | **Include drafts** | `OFF` |
| Release options | **Fallback to older releases** | `ON` |
| Release options | **Filter release titles by regex** | `^Development build` |
| Release options | **Invert regex (Filter release titles by regex)** | `OFF` |
| Release options | **Filter release notes by regex** | *(blank)* |
| Release options | **Invert regex (Filter release notes by regex)** | `OFF` |
| Release options | **Verify the 'latest' tag** | `OFF` |
| Release options | **Sort method** | `Release date` |
| Release options | **Use latest asset upload as release date** | `ON` |
| Release options | **Use release title as version string** | `OFF` |
| Version detection | **Trim version string with RegEx** | *(blank)* |
| Version detection | **Match group to use for "Trim version string..."** | *(blank)* |
| Version detection | **Reconcile version string with version detected from OS** | `OFF` |
| Version detection | **Use release date as version string (pseudo-version)** | `ON` |
| Version detection | **Use app versionCode as OS-detected version** | `OFF` |
| APK selection | **Filter links by regex** | `^RunFlow-.*-beta\..*\.apk$` |
| APK selection | **Invert regex (Filter links by regex)** | `OFF` |
| APK selection | **Attempt to filter APKs by CPU architecture if possible** | `OFF` |
| APK selection | **Include ZIP files** | `OFF` |
| APK selection | **Include tarball files (tar.gz, etc.)** | `OFF` |
| Update options | **Refresh app details before download** | `ON` *(recommended)* |
| App options | **Track-only** | `OFF` |
| App options | **App name** | `RunFlow Dev` *(optional)* |
| App options | **Expected signing certificate hashes** | `539151c5b2faa7d68bde4266a9277a7bd4fda76b091d53998a89585ab85d2094` *(optional, recommended)* |

### Copy-Paste Fields (Development)

**Filter release titles by regex**
```text
^Development build
```

**Filter links by regex**
```text
^RunFlow-.*-beta\..*\.apk$
```

### Why These Settings Matter for `development`

- **Title filter instead of tag filter:** Obtainium evaluates **Filter release titles by regex** against `release.name` first and only falls back to `tag_name` if the title is empty. Tag patterns such as `^development$` or `^v[0-9]+\.[0-9]+\.[0-9]+$` will not match because RunFlow releases always have titles (`Development build — automatic` and `RunFlow 1.0.0 — ...`).
- **Case sensitivity:** Obtainium regex filters are case-sensitive. Put `^Development build` in **Filter release titles by regex**, not **Filter release notes by regex** (the release body starts with lowercase `development build`).
- **Asset upload timestamp + pseudo-version:** The `development` prerelease reuses a single GitHub release ID, so GitHub's release `published_at` timestamp stays fixed while each new APK gets a newer upload timestamp. Enabling **Use latest asset upload as release date** and **Use release date as version string (pseudo-version)** lets Obtainium detect every new commit pushed to `master`.
- **Disable OS version reconciliation:** The installed app reports `1.0.0-beta.<sha>` while Obtainium tracks a numeric timestamp pseudo-version. Leaving **Reconcile version string with version detected from OS** enabled causes false update prompts.
- **Refresh before download:** Dev APK filenames embed the commit SHA and GitHub Actions run ID. Enabling **Refresh app details before download** avoids 404 errors if a newer build replaces the previous file between a background check and tapping **Update**.

---

## Verifying the Setup

After tapping the **`+`** button next to **App source URL**:

- **Stable:** Shows the latest `vX.Y.Z` tag and resolves `RunFlow-X.Y.Z-<sha>.apk`.
- **Development:** Shows `A pseudo-version is in use` with a numeric timestamp matching `Installed / Latest`, the upload timestamp of the latest `master` build, and `RunFlow-1.0.0-beta.<shortsha>-<sha>-run<id>.<attempt>.apk`.
- **Certificate hash:** Matches `53:91:51:C5:B2:FA:A7:D6:8B:DE:42:66:A9:27:7A:7B:D4:FD:A7:6B:09:1D:53:99:8A:89:58:5A:B8:5D:20:94`.

Enable **Background update checking interval** in Obtainium's global **Settings** if you want updates detected automatically.

---

## Switching Tracks & Troubleshooting

- **Stable to development:** Installs in place as long as the development build's `versionCode` is higher than your installed stable version.
- **Development back to stable:** Android does not allow `versionCode` downgrades. Wait for a stable release with a higher `versionCode`, or back up local data, uninstall RunFlow, and install the stable APK.
- **Legacy `Beta.v1.0`–`Beta.v3.0` builds:** Signed with a different key. Back up local data and uninstall the legacy app before installing either track above.
- **"Could not find a suitable release":** Double-check that **Filter release notes by regex** is empty, both **Invert regex** toggles are `OFF`, and the regex matches capitalization. If all fields are right and it still fails—especially on a VPN or shared IP—you may have hit GitHub's anonymous rate limit (60 requests/hour). Pause the VPN briefly or add a read-only GitHub API token in Obtainium **Settings**.
