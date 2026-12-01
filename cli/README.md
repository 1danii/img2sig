# img2sig

Imports SVG signatures into macOS Preview (and Markup). The Preview UI only lets you draw them or scan them with the camera.

```sh
swiftc -O img2sig.swift -o img2sig
./install.sh podpis.svg            # requires Full Disk Access for the terminal
```

Then open any PDF in Preview and click the signature button.

## How Preview stores signatures (macOS 27, AnnotationKit.framework)

Each signature is one item in the **iCloud Keychain** (data protection, `synchronizable=true`):

| attribute | value |
|---|---|
| class | generic password |
| service | `Signature Annotation Privacy Service` |
| label | `Signature Annotation Privacy` |
| access group | `com.apple.AnnotationKit` |
| account | signature identifier |
| data | `NSKeyedArchiver(AKSignature)` with `PKDrawing`, `CGPath`, `baselineOffset`, `creationDate` |

You cannot write to this item from outside. The access group needs an Apple entitlement, so `SecItem*` returns `-34018`.
`AKSignatureAnnotationRenderer` fills the path with `CGContextFillPath` (non-zero fill rule), so each signature must be an outline.

## Workaround: migrating legacy signatures

`-[AKSignatureModelController signatures]` checks `AKSignatureMigrationCompleted` in the suite
`com.apple.PreviewLegacySignaturesConversion` (group container) when it first loads. If the flag is NO, it runs
`_migrateLegacySignaturesFromPreviewContainer`:

1. Reads `~/Library/Containers/com.apple.Preview/Data/Library/Preferences/com.apple.Preview.signatures.plist`,
   key `items-1` = an array of NSData.
2. Each item = a keyed archive (root) of the class `PVSignature` → `PVDummySignature`, whose key `data` holds the encrypted NSData.
3. Decryption (`AKSignatureDecryptor_Mac`): `CCCrypt(decrypt, AES128, PKCS7, key16, iv=NULL)`.
   Plaintext = `SHA256(rest) ‖ rest`; `rest` = secure keyed archive of `PVSignaturePayload` → `AKPVSignaturePayload`
   with the keys `path` (NSBezierPath), `baselineHeight` (double), `creationDate`, `lastUsedDate`.
4. The key is a generic password in the file-based **login keychain**: service `Preview Signature Privacy`,
   account `Preview`, value = 32 uppercase hex characters (16 bytes). If the item is missing, Preview generates a random key.
5. `initWithDrawing:nil path:CGPath baselineOffset:creationDate:` → `signatures` KVC insert → saved to the keychain
   (by Preview itself, which has the entitlement). Then it sets the flag to YES.

`install.sh` does exactly this: it creates the key, writes the plist, and resets the flag.

## Files

- `img2sig.swift` — SVG → legacy plist (`--key`, `--height`, `--baseline`, `--out`, `--png` preview)
- `install.sh` — runs the whole import
- `tools/verify.m` — decodes the plist with AnnotationKit's own classes, to check it without Preview
- `tools/dump.m`, `tools/an.py` — ObjC runtime dump and lldb annotator (resolves selector stubs and GOT entries in the dyld cache)
