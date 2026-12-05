# Madinul Uloom Dars — Library Organizer & Data Entry

Web-based library catalog, shelf checkup, circulation (issue/return), barcode scanner/label generator, and analytics dashboard for **Madinul Uloom Dars**, backed by Supabase and full-stretch responsive desktop & mobile layouts.

## Contents

- [index.html](index.html), [styles.css](styles.css), [app.js](app.js) — Zero-dependency dashboard web app with 5 color themes (`violet`, `midnight`, `sapphire`, `burgundy`, `emerald`), A–X Malayalam section auto-fill, Code-39 barcode labels & scanner, single/bulk book deletion, and analytics.
- [supabase-schema.sql](supabase-schema.sql) — Supabase Postgres schema & RLS policies (`library_books`, `library_members`, `library_loans`).
- [server.ps1](server.ps1) — Local Windows PowerShell static HTTP preview server (`http://localhost:8090/`).
- [data/library-backup.json](data/library-backup.json) — Full JSON snapshot (**465** books across Sections A & B, **23** members, **1** loan).
- [data/library-catalog.csv](data/library-catalog.csv) — UTF-8 CSV export of the **465** books.
