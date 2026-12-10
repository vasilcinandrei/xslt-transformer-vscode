# Validation

Every check is listed in the status bar tooltip:

- **XSD** — the UBL 2.1 schema for the document type
- **Business rules** — chosen from `cbc:CustomizationID`, `cbc:ProfileID` and the seller/buyer countries (EN16931, Peppol BIS, XRechnung, NLCIUS, PINT, ...)

The status bar only says **valid** when every check ran. If rules couldn't be downloaded or Java is missing, it says **not fully checked**.
