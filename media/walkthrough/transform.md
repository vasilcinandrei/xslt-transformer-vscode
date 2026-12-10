# Transforms

- Runs Saxon-HE 12 (XSLT 1.0, 2.0, 3.0).
- Stylesheet parameters: **UBL Validator: Set Stylesheet Parameters**, or `parameters` in `.ublproject.json`.
- `xsl:result-document` files are written next to the input (or to the profile's `outputDir`).
- In the output, problems have a **Go to the XSLT line** Quick Fix.
- **Auto-transform** transforms and validates again every time you save the stylesheet, its includes or the input XML, and shows the problems on the stylesheet lines. Click its status bar item to turn it off.
