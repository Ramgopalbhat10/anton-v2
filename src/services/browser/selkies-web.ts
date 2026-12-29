/**
 * The Selkies web client's files, as the pinned Selkies release serves them. The Computer panel shows the screen
 * through Anton's own address (screen-proxy.ts), so these files run on Anton's origin: a file is passed on only when
 * its bytes hash to the value here, which the sandbox, run by the agent, cannot forge. Refresh with
 * `node --experimental-strip-types scripts/selkies-web-manifest.ts <selkies url>` whenever SELKIES_VERSION changes;
 * a sandbox whose Selkies serves other bytes is shown through VNC instead.
 */
export const SELKIES_WEB_VERSION = '2.3.2';

export type SelkiesWebFile = { sha256: string; type: string };

export const SELKIES_WEB: Readonly<Record<string, SelkiesWebFile>> = {
	'index.html': { sha256: '129a76f57450f63f1b373489fab36a39fa1f3246e74af6f83baa5ae310a102da', type: 'text/html' },
	'icon-512.png': { sha256: '871fc966baa06ee492c6a16d5cbe4c5fb9ecb5988bbfaceaa506efff4e5ba999', type: 'image/png' },
	'manifest.json': { sha256: 'acf9ee00b1c4804bf98a028fa0f0b47fecaf0993f9d9345aa5195d42dfe6a874', type: 'application/manifest+json' },
	'icon.png': { sha256: 'e7c48e39a70a28ff82868623ecea1df5425739c1b48edcb093051fe3ee2b74a6', type: 'image/png' },
	'assets/main-DY3vM3yW.js': { sha256: '1ad55d469cdcc08e7c419b2615611bcc3898c778b6d5f9023bbe558e106d5103', type: 'text/javascript' },
	'assets/rolldown-runtime-Dl_DZoUm.js': { sha256: '7a1c0346b11423c38dcbc809c9d58e8fe4ec9729b5485a68ba43b83bcbff0a89', type: 'text/javascript' },
	'assets/base-ui-GGiVNiKB.js': { sha256: '1c0bb3af714a9402347c9bb91a78a48ffb8c6dabb69b6701f8bfc9f0de890a89', type: 'text/javascript' },
	'assets/vendor-BYoW0NoG.js': { sha256: '5697fc86b4013814f93f772ea75d3dde496fe638c5882ab2fa53749e5fe69a0d', type: 'text/javascript' },
	'assets/src-C5b4gLwH.js': { sha256: '0626c1e43283a23a27d50ddc84b8b1373441691749457ef62e3245825eac3ef5', type: 'text/javascript' },
	'assets/src-CUWUOBAU.css': { sha256: '188997d2c39a74801d9aff1bb73b154069efabfb93ce242a70199011ea16d456', type: 'text/css' },
	'assets/main-BLVQmQ3v.css': { sha256: '79fce53fe7515058cc2d212bd5c8405edfd9398eaff3d3c45af48b656bfab55a', type: 'text/css' },
	'selkies-core.js': { sha256: '1d44d9249ee9e49da1c0afbe3b08f817f438aaf3cb8350d6e9792070707c6eeb', type: 'text/javascript' },
	'assets/inter-cyrillic-ext-wght-normal-msQlbvh4.woff2': { sha256: '3dbdfc81234bd786067d769931f1d0906c68d28680f642b5a3f2de7b46abb0fe', type: 'font/woff2' },
	'assets/inter-cyrillic-wght-normal-2agz58b6.woff2': { sha256: '1edcfd00add24ab7d3d5615c581ebcfcb05f18490679092d25ed39551dba086c', type: 'font/woff2' },
	'assets/inter-greek-ext-wght-normal-B3KD7d9_.woff2': { sha256: '9f4d457df581f97116a801ebbb317f42fd18c15362ac63622dcd783d757de798', type: 'font/woff2' },
	'assets/inter-greek-wght-normal-Cya7PFu9.woff2': { sha256: '3200c2fa36ae1ea9bf3090889e9c3fb97cab4422df551400eb46c2dca3c93ae3', type: 'font/woff2' },
	'assets/inter-vietnamese-wght-normal-DhWuCktV.woff2': { sha256: 'b3d4ae8f6a279afbc6693def1554dfdd725aa35e3fef0ded09e227c644a858be', type: 'font/woff2' },
	'assets/inter-latin-ext-wght-normal-D1UEuuI2.woff2': { sha256: '8bfb02595f5ea5b0869793008207c2b3cd9f8bebb4760c53f761c23c5d80b110', type: 'font/woff2' },
	'assets/inter-latin-wght-normal-B-_oQOMI.woff2': { sha256: '7607354f1c7c3affaa83d5efbc70b35528d5f4a9d2976f5537c21a5ffc9caa90', type: 'font/woff2' },
	'codecs/libopus-wasm/index.js': { sha256: 'df07552dc03e6f523a705df3b9289deeb41579eace904a5e5b8f4a1be78d1019', type: 'text/javascript' },
	'codecs/libopus-wasm/libopus.generated.js': { sha256: '01a1b7ba492f0199e77b899cccb3e48d1159f145be830b9a317814e1fb06581d', type: 'text/javascript' },
};
