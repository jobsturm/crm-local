# Changelog

All notable changes to Simpel CRM will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.0] - 2026-12-18

### Added
- **Built-in Local MCP Server**: Enable a localhost-only (`127.0.0.1`) Model Context Protocol server from General Settings with Bearer token authentication and copyable JSON config for AI assistants (read CRM data, manage customers, products, and draft offers/invoices)
- **Linked Title & Document Number**: New remembered **"Same as title" / "Zelfde als titel"** checkbox next to Document Number in the document form (enabled by default), automatically syncing the document title to `"{Type} {Document Number}"`
- **Data Vault & Stability**: Verified SHA-256 backup snapshots, optional passphrase encryption, secondary mirror sync, and hardened Electron/backend lifecycle
- **Windows Installation Note**: Added SmartScreen instructions to README and release notes for unsigned Windows builds

## [1.4.0] - 2026-07-24

### Added
- **UBL 2.1 e-invoice (XML) export** for invoices with in-app explainer (EN/NL)
- **Automatic daily backups** with 30-backup rotation and Excel-compatible CSV exports, configurable backup location
- Application now fully quits when the window is closed on all platforms (macOS fix)

## [1.3.1] - 2026-07-03

### Added
- Show app version in window title bar (e.g. "Simpel CRM v1.3.1")

## [1.3.0] - 2026-07-03

### Added
- **Auto-updates now work without paid code-signing certificates**
  - Windows: unsigned NSIS updates install automatically via electron-updater
  - macOS: new assisted-download flow — detects update, downloads DMG to ~/Downloads, and reveals in Finder for manual install
  - Platform-aware update UI with correct buttons per OS ("Install & Restart" on Windows, "Show in Finder" on macOS)

### Fixed
- Replaced inline CSS styles with Naive UI component props in settings page (AGENTS.md compliance)
- Added missing folder icon to "Show in Finder" button for visual consistency

### Removed
- Removed dead code-signing error detection UI (no longer needed with the new update flow)

## [1.2.2] - 2026-07-03

### Fixed
- Fixed VAT/BTW calculation rounding to whole euros instead of cents (e.g. €284 instead of €283.76)
- Added one-time migration to recalculate VAT amounts on all existing invoices and offers
- Fixed newlines not being preserved in PDF intro, notes and footer text fields

## [1.2.1] - 2026-02-13

### Fixed
- Fixed PDF generation on Windows displaying CSS as text instead of applying styles

## [1.0.4] - 2026-01-30

### Added
- **Bundled Backend**: Backend server now starts automatically with the app
- No need to run the backend separately - it's all in one package
- Automatic storage path in user data directory

### Fixed
- Fixed API calls in Electron to connect to bundled backend

## [1.0.3] - 2026-01-30

### Fixed
- Fixed API calls in Electron (now uses absolute URL to localhost:3456)

## [1.0.2] - 2026-01-30

### Fixed
- Fixed blank screen on app launch (use hash routing for Electron)

## [1.0.1] - 2026-01-30

### Fixed
- Fixed asset loading in Windows builds (paths now relative instead of absolute)

## [1.0.0] - 2026-01-30

### Added
- Initial release of Simpel CRM
- Customer management (create, edit, view, search)
- Document management (invoices and quotes)
- PDF generation with customizable templates
- Financial overview with quarterly reports
- Dashboard with key statistics
- Dutch BTW (VAT) declarations support
- Multi-language support (English and Dutch)
- Dark mode support
- Auto-update functionality
- Configurable storage location
- Interactive PDF preview in settings

### Features
- Local-first architecture - all data stays on your computer
- Professional PDF invoices and quotes
- Customer search and filtering
- Document status tracking
- Financial reports with charts
- Invoice aging reports
- Export to CSV and PDF
- Automatic document numbering
- Customizable company branding
