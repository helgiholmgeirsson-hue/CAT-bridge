"""Build the install bundle and Chrome Web Store ZIP from one source tree."""

import argparse
import base64
import json
import os
import re
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]


def https_origin(value):
    parts = urlsplit(value)
    if (parts.scheme != 'https' or not parts.hostname or parts.username or parts.password or parts.port
            or parts.path not in ('', '/') or parts.query or parts.fragment):
        raise ValueError('Managed URLs must be HTTPS origins.')
    return parts.scheme + '://' + parts.hostname


def public(key, pattern):
    value = os.getenv('CATBRIDGE_' + key, '').strip()
    if value and not re.fullmatch(pattern, value):
        raise ValueError(f'CATBRIDGE_{key} is invalid.')
    return value


def configured_extension(managed=False):
    manifest = json.loads((ROOT / 'extension/manifest.json').read_text(encoding='utf-8'))
    config = {}
    api = os.getenv('CATBRIDGE_HOSTED_API', '').strip()
    issuer = os.getenv('CATBRIDGE_OIDC_ISSUER', '').strip()
    audience = os.getenv('CATBRIDGE_OIDC_AUDIENCE', '').strip()
    client = public('OIDC_CLIENT_ID', r'[\w.-]{5,200}')
    if managed or any((api, issuer, audience, client)):
        if not all((api, issuer, audience, client)) or len(audience) > 200 or not audience.isprintable():
            raise ValueError('Set all four managed API and identity settings.')
        api, issuer = https_origin(api), https_origin(issuer)
        config['account'] = {'api': api, 'issuer': issuer + '/', 'clientId': client, 'audience': audience}
        manifest['host_permissions'] = [host for host in manifest['host_permissions'] if '127.0.0.1' not in host]
        manifest['host_permissions'].extend([api + '/*', issuer + '/*'])
        manifest['permissions'].extend(['identity', 'storage'])
    pilot_key = (ROOT / 'scripts/pilot-extension-public-key.txt').read_text(encoding='ascii').strip()
    encoded = os.getenv('CATBRIDGE_EXTENSION_PUBLIC_KEY', '').strip() or (pilot_key if managed else '')
    google = public('GOOGLE_CHROME_CLIENT_ID', r'\d{4,32}-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com')
    if not google and managed and encoded == pilot_key:
        google = '1013202490607-a90e66mrrdmrcre8685loiqmim8kqjbe.apps.googleusercontent.com'
    if google:
        config['googleSources'] = True
        manifest['permissions'].append('identity')
        manifest['host_permissions'].extend(['https://gmail.googleapis.com/*', 'https://www.googleapis.com/*'])
        manifest['oauth2'] = {'client_id': google, 'scopes': [
            'https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/drive.readonly',
        ]}
    extension_id = None
    if encoded:
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_der_public_key
        der = base64.b64decode(encoded, validate=True)
        key = load_der_public_key(der)
        if key.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo) != der:
            raise ValueError('Use the extension’s DER SubjectPublicKeyInfo public key.')
        manifest['key'] = encoded
        extension_id = ''.join(chr(int(digit, 16) + ord('a')) for digit in sha256(der).hexdigest()[:32])
    for field in ('permissions', 'host_permissions'):
        manifest[field] = list(dict.fromkeys(manifest[field]))
    assets = {path.relative_to(ROOT / 'extension').as_posix(): path.read_bytes()
              for path in (ROOT / 'extension').iterdir() if path.is_file() and path.suffix in {'.js', '.css', '.html'}}
    for name in manifest['icons'].values():
        assets[name] = (ROOT / 'extension' / name).read_bytes()
    assets['manifest.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    assets['config.js'] = ('globalThis.CATConfig = Object.freeze(' + json.dumps(config, ensure_ascii=True) + ');\n').encode('utf-8')
    return manifest, assets, extension_id


def package(output, managed=False):
    manifest, assets, extension_id = configured_extension(managed)
    output.mkdir(parents=True, exist_ok=True)
    version = manifest['version']
    flavor = 'Managed' if managed else 'Chrome'
    store = output / f'CAT_Bridge_{flavor}_v{version}.zip'
    with ZipFile(store, 'w', ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(assets.items()):
            archive.writestr(name, data)
    archives = [store]
    if not managed:
        install = output / f'CAT_Bridge_v{version}.zip'
        extras = [ROOT / name for name in ('README.md', 'PRIVACY.md', 'START-WINDOWS.bat')]
        extras += [ROOT / 'backend' / name for name in ('server.py', 'editor_brief.py', 'discovery.py', 'hosted.py', 'demo.html',
                                                       'requirements-hosted.txt', 'Dockerfile')]
        with ZipFile(install, 'w', ZIP_DEFLATED, compresslevel=9) as archive:
            for name, data in sorted(assets.items()):
                archive.writestr('catbridge/extension/' + name, data)
            for path in extras:
                archive.write(path, 'catbridge/' + path.relative_to(ROOT).as_posix())
        archives.append(install)
    for path in archives:
        with ZipFile(path) as archive:
            if archive.testzip() is not None:
                raise RuntimeError('Could not verify ' + path.name)
        print(path.name)
    if extension_id:
        print('Extension origin chrome-extension://' + extension_id)
        print('Account callback https://' + extension_id + '.chromiumapp.org/signin')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'dist')
    parser.add_argument('--managed', action='store_true', help='Build only the managed extension with a fixed pilot ID.')
    args = parser.parse_args()
    package(args.output, args.managed)
