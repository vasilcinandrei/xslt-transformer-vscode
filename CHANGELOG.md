# Changelog

## 2.3.0

### Removed
- The AI fix agent (Fix with AI, Fix All Errors with AI, AI provider and API key commands, and the `ublValidator.ai.*` settings). Its dependency made up most of the extension's code size.
- The "Add element (stub)" Quick Fix: it often inserted the element in the wrong place.

### Security
- **Open externally** on an attachment no longer opens files that could run as programs (e.g. `invoice.pdf.exe`, `.html`, `.bat`). Attachments are saved and opened under a name built from their real type, and only Peppol file types whose content matches the declaration are opened.
- Rule download links scraped from a publisher's page may only point to trusted GitHub repositories.

### Fixed — validation
- The status bar no longer says **UBL: valid** when checks didn't run (Java missing, rules unavailable offline, no rules known). It says **not fully checked** and the tooltip lists every check.
- Peppol BIS invoices between two French companies are no longer checked against the French CTC rules (BR-FR-08 could never pass).
- Peppol BIS Self-Billing 3.0 documents get the Self-Billing rules.
- Unknown PINT specialisations are checked against PINT, and non-EN16931 documents no longer get EN16931 errors (XSD only, marked as not fully checked).
- A damaged downloaded rule set falls back to the bundled rules and is downloaded again. Failed downloads are retried after 10 minutes instead of on every save; the first download no longer delays validation when bundled rules exist.
- Problems land on the right element: only direct children are counted along the rule's path (a `cbc:ID` inside a signature no longer catches the invoice's), elements sharing a line are told apart, and columns are set. XSD errors point at the start of the element.
- Validating an invoice with thousands of problems no longer freezes VS Code (3000 problems took 13 s to place, now 0.3 s).
- Malformed XML shows one "not well-formed" problem instead of a Java error popup per rule set.
- Rule messages no longer repeat the rule id, XML entities are decoded, and an invalid date is reported once instead of twice.
- UBL 2.2/2.3 document types without a 2.1 schema no longer show an error popup on every save.
- Documents in a Peppol SBDH envelope are detected and validated.
- Problems that keep checks from running are shown in one notification (with *Install Java* / *Set Java Path* buttons when Java is missing), and validate-on-save doesn't repeat it.

### Fixed — XSLT
- Large transforms no longer freeze VS Code: reading the output and the trace data was quadratic (a 9 MB input took 207 s; an 11 MB input with 19 MB of output now takes about 2.5 s).
- The output is now exactly what Saxon produces. Previously tracing could change it: trace attributes leaked into `xsl:result-document` files, and `serialize()`, `deep-equal()` or attribute counts on variables gave different results.
- `xsl:result-document` with a relative href works and writes next to the input XML.
- ISO-8859-1 and UTF-16 stylesheets are no longer corrupted when traced.
- A DTD next to the input XML is read again (entities and default attributes were silently dropped).
- Cancelling or timing out one transform no longer cancels other transforms and validations waiting for Java; each time limit starts when Java starts on that request.
- The error shown for a failed transform is the real error, not an earlier `xsl:message`, and temp file names no longer appear in messages.
- Errors on elements made with `xsl:element`, `xsl:copy` or `xsl:copy-of` link to the element they sit in (and say so) instead of an unrelated line.
- Watch mode: fixing a broken include re-runs it, the output tab is updated on every run, and stopping during a run no longer leaves stale problems.
- Unsaved changes to included stylesheets are saved before a transform.
- Transform output gets a real tab name (`<stylesheet>.output.xml`, offered when saving) instead of its first line, reuses its tab, and gets the right language (XML, HTML, JSON or text).
- The input and stylesheet pickers show workspace-relative paths.
- Installing Java takes effect without restarting VS Code; Java is also found through `JAVA_HOME`.

### Fixed — Preview and Peppol panel
- PINT receivers that register wildcard document types are recognised (they were all shown as not accepting the document).
- The Peppol panel finds the parties in documents with attachments larger than about 2 MB.
- Failed Peppol lookups are retried instead of being cached for 10 minutes. In manual mode the Check button in the title bar works, and earlier results stay visible.
- Endpoint IDs are checked before looking them up (Norwegian, Belgian, Swedish, GLN, VAT and other formats, and the EAS code list).
- The preview keeps the last readable version while the XML is briefly broken, and no longer redraws every PDF on each keystroke.
- Sub-lines, application responses and order line prices are shown; long words and descriptions no longer break the layout.
- Filenames with an apostrophe or character references, and attachments in comments, are handled correctly. A disallowed mimeCode is a problem (BR-CL-24), not a warning.

### Added
- **Text actions at the top of the file:** **Validate · Preview · Check Peppol** on UBL documents and **Transform · Auto-transform** on stylesheets (**Stop auto-transform** while it is on), so the main actions are visible by name. On by default; `ublValidator.codeLens` turns them off.
- **Actions in the status bar:** the same actions as buttons next to the UBL status (**✓ Validate · Preview · Check Peppol**, **▶ Transform · Auto-transform**), so they stay visible while scrolling. `ublValidator.statusBarActions` turns them off.
- **Watch mode is now called Auto-transform**, which says what it does: transform and validate again on every save. Commands **Start Auto-transform** / **Stop Auto-transform**; the status bar shows *Auto-transform: valid* or the number of errors. Command IDs are unchanged, so keybindings keep working.
- **Problems follow the open document:** the Problems panel lists only the problems of the invoice or transform output on screen, instead of piling up every document validated in the session. Switching back to a tab shows its problems again without re-validating. Set `ublValidator.problems` to `allFiles` for the old behaviour.
- **Readable schema errors:** the parser code (`cvc-complex-type.2.4.a` etc.) moved to the Problems code column, and the common messages are reworded, e.g. "Unexpected element cbc:DueDate. Expected here: cbc:CopyIndicator, cbc:UUID, cbc:IssueDate (a required element is missing, or elements are in the wrong order)." Broken XML is labelled "Not well-formed XML", and the status bar and summary say the business rules were not checked until it is fixed.
- **SMP signature check** in the Peppol panel: the receiver's SMP answer must be signed by the Peppol SMP CA (G3) of the network. Tampered answers, other CAs and production certificates on the test network are flagged. The Peppol CA certificates are bundled and verified against their published fingerprints.
- `ublValidator.rules.customSchematron` accepts `.sch` files (compiled with the bundled SchXslt2 and cached until the file changes) and can be set per workspace.
- New icon, README screenshots and animated walkthroughs of each feature, recorded from a real VS Code window with the pointer and key presses shown (`npm run demo:gifs` re-records them on macOS).
- Stylesheet parameters, initial template and initial mode (asked for, remembered, or set in `.ublproject.json` with `parameters`, `initialTemplate`, `initialMode`, `outputDir`). **Set Stylesheet Parameters** command.
- Profiles in `.ublproject.json` are used automatically when the active file is a profile's stylesheet or input. **Create Project Config** picks real files.
- `ublValidator.tracing` and `ublValidator.showJavaWarning` settings.
- Peppol panel: a one-line *deliverable / not deliverable* summary per network, the time of each check, accepted processes when the process doesn't match, and not-yet-valid certificates.
- A **Get started** walkthrough and a welcome view in the Peppol panel.

### Changed
- All commands are in one **UBL Validator** category with shorter names. The title bar shows ▶ (transform) on stylesheets and plain XML, and validate, preview and Peppol buttons only on UBL documents.
- The Java warning only appears when a UBL document or stylesheet is opened, and has *Don't Show Again*.
- The extension declares that it doesn't run in untrusted workspaces.
- Rule sets switched off in `ublValidator.rules.disabled` no longer make the status bar say "not fully checked".
- Preview: party cards use the full width, so VAT numbers and endpoint IDs no longer wrap.

## 2.2.0

### Added
- **Peppol Network panel** (new UBL Validator icon in the Activity Bar). For the open UBL document it shows the sender and receiver from their `cbc:EndpointID`s. For the Peppol production and test networks it shows:
  - whether each participant is registered, and at which SMP;
  - whether the receiver accepts this exact document type and process;
  - the receiver's access point and certificate (expiry, test or production CA);
  - the name registered in the Peppol Directory, flagged when it differs from the document.
- Lookups run while the panel is visible and are cached for 10 minutes. `ublValidator.peppol.lookup` switches them to manual or off, and `ublValidator.peppol.networks` chooses the networks.
- **UBL: Check Peppol Participants** command.
- **UBL Preview** (preview button on XML files): opens beside the editor and updates as you type, including on transform output.
  - **Document tab:** a readable invoice or credit note (parties, references, lines, allowances and charges, VAT breakdown, payment details, totals), with codes spelled out. Other UBL types show their header, parties and lines.
  - **Attachments tab:** embedded files from `cbc:EmbeddedDocumentBinaryObject`, with PDFs rendered inside VS Code (pdf.js), images and text inline, and save and open-externally buttons.
  - **Attachment checks:** missing `mimeCode` or `filename`, types Peppol doesn't allow, content that doesn't match the declared type (e.g. a PNG labelled as PDF), invalid base64 and very large files. External references are listed too.

### Fixed
- The transform and validate buttons are back in the editor title bar on both XML and XSLT files (2.1.0 showed transform only on stylesheets and validate only on XML).
- Transforming from an XML file uses it as the input and only asks for the stylesheet, offering the one you used last with that file.
- Validate on a stylesheet runs the transform and validates its output.

## 2.1.1

### Fixed
- Stylesheet error messages showed temporary file paths or `file:` URIs instead of your file's path on Windows and for folders with accented letters (e.g. `Facturé`). Watch mode can now place these errors on the right line.

## 2.1.0

**Requires Java 11 or newer** (previously Java 8) and VS Code 1.90 or newer.

### Fixed
- XSLT 2.0/3.0 stylesheets failed or produced wrong output on macOS/Linux, because the system `xsltproc` (XSLT 1.0 only) was preferred over Saxon. All transforms now use the bundled Saxon-HE.
- A failed transform no longer returns its partial output as if it had succeeded.
- `xsl:include`, `xsl:import`, `document()` and `unparsed-text()` with relative paths broke when error tracing was on.
- Error tracing could change the stylesheet's behaviour (comments injected into `as="element()*"` variables, typed templates, `xsl:choose`) and broke on paths containing `--` or `|`. Tracing now uses a trace attribute on literal result elements, covers included stylesheets, and keeps stylesheet line numbers unchanged.
- "Fix All Errors with AI" worked from stale line numbers and output after the first fix. Each fix now re-traces before the next error.
- AI fixes wrote straight to disk, bypassing unsaved editor changes and Undo. They now go through the editor and can be undone.
- AI fixes for stylesheets over 5000 lines never worked. Large stylesheets are now fixed one template at a time.
- `Cmd+Shift+V` no longer replaces Markdown preview outside XML files, and the editor title buttons only appear on XML/XSLT files.
- The default AI provider was inconsistent (`gemini` in settings, `anthropic` in code), and the configured provider was ignored.
- Watch mode put output-line numbers onto the XSLT file. Problems now appear on the stylesheet lines that produced them.
- The mapping view highlighted lines in the input XML using stylesheet line numbers. It now shows the stylesheet.
- UBL detection now checks the root element's namespace.
- Schematron error locations with a repeated element (e.g. the second invoice line) pointed at the first occurrence.

### Security & privacy
- XSD validation and transforms no longer resolve external entities or DTDs in documents (XXE).
- AI fixes ask for consent once per provider before sending data; input XML can be excluded or capped.
- AI requests have a timeout and can be cancelled.

### Added
- **Country-specific business rules, picked automatically and always current.** The extension reads the document's CustomizationID, ProfileID and seller/buyer countries and runs the matching official rules. These are downloaded from the publishers on first use, cached, and checked daily for updates:
  - EN16931
  - Peppol BIS Billing 3.0 (with its national rules for NO, SE, DK, IT, NL, DE, GR, IS, SK)
  - XRechnung (DE)
  - NLCIUS / SI-UBL 2.0 (NL)
  - France CTC BR-FR / EXTENDED-CTC-FR
  - RO_CIUS (RO)
  - HR CIUS 2025 (HR)
  - Peppol PINT (AU/NZ, JP, SG, MY, AE)
  - Peppol BIS post-award transactions (Order, Despatch Advice, Catalogue, ...)
- Rule sets that are only published as Schematron are compiled locally with the bundled SchXslt2.
- The list of rule sets (`rules/catalog.json`) is refreshed from the repository, so new countries don't need an extension update.
- Downloaded rules run sandboxed (no file writes, no network, no reads outside their folder) and only come from allowlisted hosts.
- **UBL: Show Business Rules**, **UBL: Update Business Rules** and **UBL: Download All Business Rules** commands.
- Bundled offline rules updated to EN16931 1.3.17 and Peppol BIS 3.0.22.
- Validate on save for UBL documents, with the result in the status bar.
- Validation of unsaved and untitled documents.
- Settings to disable individual rule sets, add custom Schematron rules, replace the XSD schemas, and choose the Java executable.
- Watch mode, mapping view and `.ublproject.json` profiles (with schema validation) are now available as commands.
- The transform remembers the last input XML per stylesheet and reuses the output tab.
- **UBL: Select AI Provider** and **UBL: Show Validator Info** commands.
- AI fixes that resolve the error but add new ones ask whether to keep them.
- Updated default AI models; Anthropic calls use the official SDK.

### Performance
- One long-lived Java process serves all transforms and validations, and the EN16931/Peppol rules are compiled once per session instead of on every run.

### Development
- Saxon-HE 12.10, esbuild bundle, ESLint config, unit, integration and VS Code end-to-end tests, and GitHub Actions CI on Linux, macOS and Windows.

## 2.0.1
- Increased the transform output buffer to 1 GB; fixed the icon.

## 2.0.0
- AI fix agent for UBL validation errors; streamlined transform.

## 1.3.0
- Bundled Saxon-HE 10.9 and a Java XSD validator; Java became the only required dependency.

## 1.2.0
- Automatic validation after an XSLT transform, with errors traced back to the XSLT line.
- Missing-element Quick Fixes; Windows path and CRLF fixes.

## 1.1.0
- UBL 2.1 validation: XSD for all document types, EN16931 and Peppol BIS 3.0 rules.

## 1.0.0
- Initial XSLT transformation.
