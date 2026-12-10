# UBL Validator — XSLT Transformer & UBL 2.1 Validation

Transform XML with XSLT 1.0, 2.0 or 3.0 and validate UBL 2.1 documents against the OASIS XSD and the **latest official business rules for the document's country and specification**: EN16931, Peppol BIS, XRechnung, NLCIUS, France CTC, RO_CIUS, HR CIUS, Peppol PINT and more. Every error is traced back to the XSLT line that produced it. Java 11+ is the only thing you need to install.

[![Ko-fi](https://img.shields.io/badge/Support%20on-Ko--fi-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/andreivasilcin)

<p align="center"><img src="media/screenshots/validate.gif" alt="Validating an invoice: the missing issue date shows as an XSD error and a Peppol rule, then is fixed and re-validated on save" width="760"></p>

## Features

### XSLT transformation with automatic validation
- **Saxon-HE 12** for every transform: XSLT 1.0, 2.0 and 3.0 behave the same on macOS, Linux and Windows.
- **Transform from the stylesheet you're editing**: with an `.xsl` file open, click the ▶ button. The input XML you used last time with that stylesheet is offered first. Unsaved changes to the stylesheet, its includes and the input are saved first.
- **Stylesheet parameters, initial template and mode**: required `xsl:param`s are asked for once and remembered (**UBL Validator: Set Stylesheet Parameters** changes them), or set them in a project profile. A stylesheet that only has `xsl:initial-template` is started from it.
- **`xsl:result-document`**: extra outputs are written next to the input XML (or to the profile's `outputDir`) and listed in the *UBL Validator* output channel.
- **Exactly Saxon's output**: tracing runs an instrumented copy separately, so the output you see is byte-for-byte what the stylesheet produces. A local DTD next to the input is read (entities, default attributes), as Saxon's command line does.
- **Automatic UBL validation**: if the output is a UBL document, XSD, EN16931 and Peppol checks run straight away.
- **Errors traced to your XSLT**: each problem in the output links (in the Problems panel, under *Related Information*, and through the Quick Fix **Go to the XSLT line**) to the stylesheet line that created the element, including in modules pulled in with `xsl:include` / `xsl:import`. Elements made with `xsl:element` or `xsl:copy` link to the literal element they sit in, and say so. Turn tracing off with `ublValidator.tracing` for very large transforms.

<p align="center"><img src="media/screenshots/transform.gif" alt="Transforming with a stylesheet: the problem in the output links back to the XSLT line that produced it" width="760"></p>

- **Auto-transform**: click **Auto-transform** and pick an input XML once. From then on, every save of the stylesheet, any of its includes, or the input XML transforms and validates again, updates the output tab without taking you away from the stylesheet, and shows the problems right on the XSLT lines. The status bar shows the latest result (e.g. *Auto-transform: valid*); click it, or run **Stop Auto-transform**, to turn it off. Use **Transform** to run once, **Auto-transform** while you are editing a mapping.
- **Mapping view**: **Show XSLT-to-Output Mapping** puts the stylesheet and output side by side. Click a line to see what produced it; double-click to jump to it in the editor.

<p align="center"><img src="media/screenshots/auto-transform.gif" alt="Auto-transform: problems appear on the stylesheet line and clear after moving the line and saving" width="760"></p>

<p align="center"><img src="media/screenshots/mapping.gif" alt="Mapping view: stylesheet and output side by side, with the problem line linked to the XSLT line" width="760"></p>

- **Compile and runtime errors with real line numbers**: stylesheet errors point at your file and line (the first real error, not an earlier `xsl:message`), and `xsl:message` output goes to the *UBL Validator* output channel.

### UBL 2.1 validation
- **XSD** for all 65+ UBL 2.1 document types (Invoice, CreditNote, Order, DespatchAdvice, ...).
- **The right business rules, picked from the document itself**: the extension reads `cbc:CustomizationID`, `cbc:ProfileID` and the seller/buyer countries, then runs the matching rule sets. See [Business rules by country](#business-rules-by-country).
- **Always the latest rules**: rule sets are downloaded from their official publishers the first time they're needed, cached, and checked for updates daily. The bundled EN16931 and Peppol rules are used when you're offline.
- **Your own rules**: list Schematron files (`.sch`, compiled automatically and cached, or compiled XSLT) in `ublValidator.rules.customSchematron`. The setting can live in the workspace, so a team can keep its rules in the repository.
- **Validate on save**: UBL documents are checked whenever you save them, and the result shows in the status bar. Other XML files are ignored. The status bar says **valid** only when every check ran; if Java is missing or a rule set couldn't be downloaded it says **not fully checked**, and the tooltip lists each check.
- **Peppol envelopes**: documents wrapped in an SBDH `StandardBusinessDocument` are validated, previewed and checked as the UBL document inside.
- **Unsaved and untitled documents** are validated as they are in the editor.

### UBL Preview
Click the preview button in the title bar of a UBL file (or run **Open UBL Preview**). A panel opens beside the editor and follows the active document as you type, so it also works on transform output. While the XML is briefly broken, the last readable version stays on screen.
- **Document:** the invoice or credit note as a readable document: parties with addresses and IDs, references, lines, allowances and charges, the VAT breakdown, payment details (IBAN, payment reference, mandate) and totals. Codes are spelled out (380 → Commercial invoice, S → Standard rate, 58 → SEPA credit transfer). Sub-lines are shown under their line. Application responses (Invoice Response, MLR) show the response code, reasons and line responses; other UBL types show their header, parties and lines (with prices when present).
- **Attachments:** every embedded file (`cbc:EmbeddedDocumentBinaryObject`). PDFs are rendered inside VS Code; images and text are shown inline; any file can be saved. **Open externally** only opens Peppol file types whose content matches the declaration, saved under a name built from the real type, so an attachment can never run as a program. Each attachment is checked for a missing `mimeCode` or `filename`, types Peppol doesn't allow, content that doesn't match the declared type, invalid base64 and very large files. External references are listed too.

<p align="center"><img src="media/screenshots/preview.gif" alt="UBL Preview: the invoice as a document, updating while the XML is edited, and the embedded PDF" width="760"></p>

### Peppol Network panel
Click the **UBL Validator** icon in the Activity Bar while a UBL document is open. The panel reads the sender and receiver from their `cbc:EndpointID`s and checks them on the Peppol **production** and **test** networks:
- **Registered?** Looked up in the Peppol SML; the panel also shows which SMP holds the participant.
- **Can the receiver accept this document?** The receiver's SMP must list the document's type (from `cbc:CustomizationID`) and process (from `cbc:ProfileID`). If it doesn't, the panel lists what the receiver does accept.
- **Access point:** transport profile and URL, and the certificate's issuer and expiry. Expired certificates, and production endpoints with test certificates, are flagged.
- **Directory name:** the name registered in the Peppol Directory, flagged when it doesn't match the document.
- **SMP signature:** the SMP's answer must be signed by a certificate from the Peppol SMP CA (generation 3) of that network. A changed answer, a certificate from another CA, or a production certificate on the test network is flagged. The Peppol CA certificates are bundled and checked against their published fingerprints.

<p align="center"><img src="media/screenshots/peppol.gif" alt="Checking the receiver on the Peppol network from the Command Palette" width="760"></p>

<p align="center"><img src="media/screenshots/peppol-panel.png" alt="Peppol Network panel: receiver registered on production, accepts the document type and process, SMP signature verified" width="340"></p>

It also flags missing or malformed `EndpointID`s (the scheme must be a four-digit EAS code). Lookups only run while the panel is visible and are cached for 10 minutes. Set `ublValidator.peppol.lookup` to `manual` or `off` if participant IDs shouldn't be sent to the Peppol infrastructure.

## Quick start

### 1. Install Java 11 or newer

| Platform | Command |
|---|---|
| macOS | `brew install openjdk` |
| Ubuntu / Debian | `sudo apt install openjdk-17-jre` |
| Fedora / RHEL | `sudo dnf install java-17-openjdk` |
| Windows | `winget install EclipseAdoptium.Temurin.21.JRE` or [adoptium.net](https://adoptium.net/) |

Check with `java -version`. If the Java on your `PATH` is older, point `ublValidator.javaPath` at a newer one.

### 2. Install the extension
Search for **"UBL Validator"** in the Extensions view and click Install.

### 3. Try it
- **Validate**: open a UBL XML file and press `Cmd+Shift+V` / `Ctrl+Shift+V`, or just save it.
- **Transform**: open an `.xsl` file and click the transform button in the editor title bar (or run **UBL Validator: Transform XML with XSLT**).
- The extension's GitHub repository has a working example in `examples/ubl/`: an order XML, an XSLT 2.0 mapping with an `xsl:include`, and the Peppol invoice it produces.

## Business rules by country

| Document says (CustomizationID / ProfileID / countries) | Rules run | Published by |
|---|---|---|
| `…#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0` | Peppol BIS Billing 3.0, with its own CEN rules and the national rules for **NO, SE, DK, IT, NL, DE, GR, IS, SK**, which switch on from the seller's country | OpenPeppol |
| `…urn:xeinkauf.de:kosit:xrechnung_3.0` (Germany) | EN16931 + XRechnung 3.0 | KoSIT |
| `…urn:fdc:nen.nl:nlcius:v1.0` (Netherlands) | NLCIUS / SI-UBL 2.0 (+ G-account extension) | Simplerinvoicing / Peppol Authority NL |
| France profiles (`S1`…`M9`, `urn:peppol:france:billing…`) or FR seller **and** FR buyer (not Peppol BIS Billing, which follows Peppol rules) | EN16931 + BR-FR (AFNOR XP Z12-012); EXTENDED-CTC-FR for `…extended-ctc-fr` | FNFE-MPE |
| `…urn:efactura.mfinante.ro:CIUS-RO` (Romania) | RO_CIUS | ANAF / Ministry of Finance |
| `…urn:mfin.gov.hr:cius-2025…` (Croatia) | EN16931 + HR CIUS 2025 + extension | Porezna uprava |
| `urn:peppol:pint:billing-1@aunz-1` / `@jp-1` / `@sg-1` / `@my-1` / `@ae-1` (+ self-billing) | Peppol PINT for Australia/New Zealand, Japan, Singapore, Malaysia, UAE | OpenPeppol |
| `…#compliant#urn:fdc:peppol.eu:2017:poacc:selfbilling:3.0` | EN16931 + Peppol BIS Self-Billing 3.0 | OpenPeppol |
| `urn:fdc:peppol.eu:poacc:trns:…:3` | Peppol BIS Order, Despatch Advice, Catalogue, Order Response, Order Change/Cancellation, Order Agreement, Invoice Response, MLR, Punch Out | OpenPeppol |
| any other `urn:cen.eu:en16931:2017…` | EN16931, with a note that no country-specific rules are known | CEN |
| any other `urn:peppol:pint:…` | Peppol PINT (international), with a note | OpenPeppol |
| anything else (e.g. non-EU UBL) | XSD only; the status bar says **not fully checked** | — |

- **Covered through EN16931 and Peppol, with no national UBL rules of their own:** Belgium, Luxembourg, Austria, Slovakia, Ireland, Latvia, Lithuania and Finland.
- **Not UBL, so they can't be validated as UBL:** Poland (KSeF), Hungary, Czechia (ISDOC), Slovenia (e-SLOG), Italian invoices (FatturaPA), Spain (Facturae) and Estonia. Serbia uses UBL but publishes no official rules.

**Show Business Rules for This Document** shows what the open document contains, which rules apply and why, and every rule set with its installed version. **Update Business Rules** checks for updates now. **Download All Business Rules** fetches everything for offline use.

The list of rule sets comes from [`rules/catalog.json`](rules/catalog.json), which is refreshed daily from this repository. New countries and moved downloads therefore reach users without an extension update.

**Safety:**
- **Where rules come from:** downloads only come over https from the publishers' hosts (GitHub, docs.peppol.eu, mfinante.gov.ro, porezna.gov.hr).
- **What the remote list can change:** the daily-refreshed catalog can only use GitHub repositories that are already in the bundled catalog, unless you allow more with `ublValidator.rules.allowedRepos`.
- **What rules can do:** downloaded and custom rules run sandboxed. They can't write files, use the network, read outside their own folder or see environment variables, and they have a time limit.
- **Settings a project can't override:** settings that run code or choose download sources can only be set in your user settings, not by a project's `.vscode/settings.json`.

## Commands

All commands are under **UBL Validator** in the Command Palette.

| Command | What it does |
|---|---|
| Transform XML with XSLT | Transform, show the output, validate it if it's UBL |
| Start Auto-transform / Stop Auto-transform | Transform and validate again on every save |
| Show XSLT-to-Output Mapping | Side-by-side stylesheet ↔ output view |
| Set Stylesheet Parameters | View and change the `xsl:param` values used for a stylesheet |
| Create Project Config | Write a `.ublproject.json` with input/stylesheet profiles |
| Validate UBL Document | XSD + business rules (`Cmd+Shift+V` / `Ctrl+Shift+V` in XML files) |
| Validate UBL Document (XSD Only / Business Rules Only) | One part of the validation |
| Open UBL Preview | Readable document view plus embedded attachments |
| Check Peppol Participants | Open the Peppol Network panel and re-check the open document |
| Show Business Rules for This Document | Which rules apply to the open document and why; all rule sets and versions |
| Update Business Rules | Check every downloaded rule set for a new version now |
| Download All Business Rules (Offline Use) | Fetch every rule set for offline use |
| Show Validator Info | Java and Saxon versions, active settings |

The main actions also appear as text at the top of the file: **Validate · Preview · Check Peppol** on UBL documents and **Transform · Auto-transform** on stylesheets (setting `ublValidator.codeLens`), and as buttons in the status bar that stay visible while you scroll (setting `ublValidator.statusBarActions`). The title bar shows ▶ (transform) on stylesheets and plain XML, and validate, preview and Peppol buttons on UBL documents. A **Get started with UBL Validator** walkthrough is in *Help → Welcome*.

## Settings

| Setting | Default | Description |
|---|---|---|
| `ublValidator.validateOnSave` | `true` | Validate UBL documents when saved |
| `ublValidator.codeLens` | `true` | Show Validate · Preview · Check Peppol / Transform · Auto-transform as text at the top of the file |
| `ublValidator.statusBarActions` | `true` | Show the same actions as status bar buttons, always visible |
| `ublValidator.problems` | `visibleFiles` | The Problems panel lists only the problems of the documents on screen; `allFiles` keeps every validated document listed |
| `ublValidator.rules.source` | `latest` | `latest`: download current official rules; `bundled`: offline, EN16931 + Peppol only |
| `ublValidator.rules.disabled` | `[]` | Rule set ids never to run (e.g. `peppol-bis`, `fr-ctc`) |
| `ublValidator.rules.autoUpdate` | `true` | Check downloaded rule sets for updates daily |
| `ublValidator.rules.catalogUrl` | this repo's `rules/catalog.json` | Where the list of rule sets is refreshed from (empty = bundled list only) |
| `ublValidator.rules.allowedHosts` | `[]` | Extra hosts rule sets may be downloaded from |
| `ublValidator.rules.allowedRepos` | `[]` | Extra GitHub repos (`owner/name`) the remote catalog may use |
| `ublValidator.rules.customSchematron` | `[]` | Extra Schematron rules: `.sch` files or compiled XSLT (can be set per workspace) |
| `ublValidator.artifactsPath` | `""` | Folder with replacement UBL XSD schemas (same layout as the bundled `validation-artifacts`) |
| `ublValidator.transformTimeoutSeconds` | `120` | Stop a transform or validation that runs longer |
| `ublValidator.peppol.lookup` | `auto` | Peppol Network panel: `auto` (while visible), `manual`, or `off` |
| `ublValidator.peppol.networks` | both | Which Peppol networks to check: `production`, `test` |
| `ublValidator.javaPath` | `""` | Java executable to use (Java 11+) |
| `ublValidator.tracing` | `true` | Link output problems to XSLT lines (runs the stylesheet twice) |
| `ublValidator.showJavaWarning` | `true` | Warn when a UBL document or stylesheet is opened and no Java 11+ is found |

Java is looked up in `ublValidator.javaPath`, then on `PATH`, then in `JAVA_HOME`.

### Project profiles (`.ublproject.json`)
When the active file is a profile's stylesheet or input XML, the transform, auto-transform and mapping commands use that profile (with its parameters, mode and validation scope) without asking for files. With no stylesheet or XML open, you pick a profile. Create the file with **Create Project Config**; it is schema-checked as you edit it.

```json
{
  "version": 1,
  "defaultProfile": "invoice",
  "profiles": [
    {
      "name": "invoice",
      "sourceXml": "input/order.xml",
      "xsltStylesheet": "mappings/to-invoice.xsl",
      "validationScope": "full",
      "parameters": { "issueDate": "2026-12-10" },
      "outputDir": "out"
    }
  ]
}
```

## Bundled offline rules

Used when a rule set can't be downloaded, or with `ublValidator.rules.source` set to `bundled`:

| Rule set | Version |
|---|---|
| OASIS UBL XSD | 2.1 |
| CEN EN16931 UBL Schematron | 1.3.17 (2026-10-12) |
| Peppol BIS Billing 3.0 Schematron | 3.0.22 (2026-11-04) |

## Requirements
- VS Code 1.90 or newer
- Java 11 or newer

Everything else is bundled: Saxon-HE 12.10 (MPL-2.0) with xmlresolver (Apache-2.0), SchXslt2 (MIT) for compiling Schematron, the UBL 2.1 schemas, and offline copies of the EN16931 and Peppol rules. Other rule sets are downloaded on first use; this needs internet access once per rule set and version.

## Release notes
See [CHANGELOG.md](CHANGELOG.md).

## Support
If you find this extension useful, consider [supporting development on Ko-fi](https://ko-fi.com/andreivasilcin).

## Contributing
Issues and pull requests are welcome on [GitHub](https://github.com/vasilcinandrei/xslt-transformer-vscode). See [QUICKSTART.md](QUICKSTART.md) for the development setup.

## License
MIT License - Copyright (c) 2025 Andrei Vasilcin

Bundled components have their own licenses:
- UBL 2.1 XSD: OASIS IPR Policy
- EN16931: EUPL-1.2
- Peppol BIS 3.0: MPL-2.0
- Saxon-HE 12.10: MPL-2.0
- xmlresolver: Apache-2.0
- SchXslt2: MIT
- pdf.js: Apache-2.0
- Downloaded rule sets keep their publishers' licenses (listed in **Show Business Rules for This Document** and `rules/catalog.json`).

See `validation-artifacts/README.md` for details.
