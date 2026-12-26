"""Retrieve public references without forwarding a browser session or credentials."""

import base64
import http.client
import ipaddress
import posixpath
import re
import socket
import ssl
import time
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
from io import BytesIO
from urllib.parse import quote, unquote, urljoin, urlsplit, urlunsplit


MAX_DOCUMENT = 6 * 1024 * 1024
MAX_TEXT = 80000
TEXT_EXTENSIONS = {'.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.tmx', '.tbx', '.xlf', '.xliff', '.mxliff', '.sdlxliff'}
OFFICE_EXTENSIONS = {'.docx', '.xlsx', '.odt'}
TLS = ssl.create_default_context()


def safe_url(raw):
    if not isinstance(raw, str) or not raw or len(raw) > 2048 or re.search(r'[\x00-\x20\x7f\\]', raw):
        raise ValueError('Enter a public HTTPS link.')
    parts = urlsplit(raw)
    if parts.scheme != 'https' or parts.username or parts.password or parts.port not in (None, 443) or not parts.hostname:
        raise ValueError('Enter a public HTTPS link without a username or password.')
    try:
        host = parts.hostname.rstrip('.').encode('idna').decode('ascii').lower()
    except UnicodeError:
        raise ValueError('The link’s hostname is invalid.') from None
    if '.' not in host or len(host) > 253 or any(not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in host.split('.')):
        raise ValueError('Enter a public website hostname.')
    if host.endswith(('.localhost', '.local', '.internal', '.home.arpa')):
        raise ValueError('Private network links are unavailable.')
    return urlunsplit(('https', host, quote(parts.path or '/', safe="/%:@!$&'()*+,;=-._~"),
                       quote(parts.query, safe="%=&+/:?@[]!$'()*;,.-_~"), ''))


def public_ips(host):
    addresses = list(dict.fromkeys(entry[4][0] for entry in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)))
    if not addresses:
        raise ValueError('The website could not be found.')
    for address in addresses:
        ip = ipaddress.ip_address(address)
        translated = any(getattr(ip, attr, None) for attr in ('ipv4_mapped', 'sixtofour', 'teredo'))
        if not ip.is_global or ip.is_multicast or ip.is_reserved or getattr(ip, 'is_site_local', False) or translated:
            raise ValueError('The link resolves to a private or reserved network.')
    return addresses


class PublicConnection(http.client.HTTPSConnection):
    def __init__(self, host, address, timeout):
        super().__init__(host, port=443, timeout=timeout, context=TLS)
        self.address = address

    def connect(self):
        sock = socket.create_connection((self.address, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except OSError:
            sock.close()
            raise


def time_left(deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError()
    return min(8, remaining)


def read_response(response, deadline):
    if response.getheader('Content-Encoding', 'identity').lower() not in ('identity', ''):
        raise ValueError('The server returned an unsupported response encoding.')
    length = response.getheader('Content-Length')
    if length and (not length.isascii() or not length.isdecimal() or int(length) > MAX_DOCUMENT):
        raise ValueError('The download exceeds 6 MB.')
    blocks = bytearray()
    while True:
        time_left(deadline)
        block = response.read1(min(65536, MAX_DOCUMENT + 1 - len(blocks)))
        if not block:
            return bytes(blocks)
        blocks.extend(block)
        if len(blocks) > MAX_DOCUMENT:
            raise ValueError('The download exceeds 6 MB.')


def fetch_public(url, deadline):
    for _ in range(5):
        url = safe_url(url)
        parts = urlsplit(url)
        ips = public_ips(parts.hostname)
        target = parts.path + ('?' + parts.query if parts.query else '')
        for address in ips[:3]:
            connection = PublicConnection(parts.hostname, address, time_left(deadline))
            try:
                connection.request('GET', target, headers={
                    'User-Agent': 'CATBridge/1.0 (public translation references)',
                    'Accept': 'text/html,text/plain,text/csv,application/pdf,application/xml,*/*;q=0.2',
                    'Accept-Encoding': 'identity', 'Connection': 'close',
                })
                with connection.getresponse() as response:
                    if response.status in (301, 302, 303, 307, 308):
                        location = response.getheader('Location')
                        if not location:
                            raise ValueError('The site sent an invalid redirect.')
                        url = urljoin(url, location)
                        break
                    if not 200 <= response.status < 300:
                        raise ValueError(f'The site returned HTTP {response.status}.')
                    return url, response.getheader('Content-Type', ''), read_response(response, deadline)
            except (OSError, http.client.HTTPException):
                continue
            finally:
                connection.close()
        else:
            raise ValueError('The site could not be reached securely.')
    raise ValueError('The link redirects too many times.')


class PageText(HTMLParser):
    blocks = {'address', 'article', 'br', 'div', 'h1', 'h2', 'h3', 'h4', 'li', 'p', 'section', 'td', 'tr'}
    skip = {'script', 'style', 'svg', 'template', 'noscript', 'iframe', 'form', 'head'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.ignore = []
        self.parts = []
        self.length = 0
        self.title = []
        self.in_title = False
        self.links = []
        self.anchor = None

    def append(self, text):
        if self.length < MAX_TEXT:
            self.parts.append(text)
            self.length += len(text)

    def handle_starttag(self, tag, attrs):
        if tag == 'title':
            self.in_title = True
        if tag in self.skip:
            self.ignore.append(tag)
        if self.ignore:
            return
        if tag in self.blocks:
            self.append('\n')
        if tag == 'a' and len(self.links) < 120:
            href = dict(attrs).get('href')
            if href and len(href) <= 2048:
                self.anchor = (href, [])

    def handle_endtag(self, tag):
        if tag == 'title':
            self.in_title = False
        if self.ignore:
            if tag == self.ignore[-1]:
                self.ignore.pop()
            return
        if tag in self.blocks:
            self.append('\n')
        if tag == 'a' and self.anchor:
            href, label = self.anchor
            self.links.append((href, ' '.join(label).strip()[:100]))
            self.anchor = None

    def handle_data(self, data):
        if self.in_title and len(self.title) < 10:
            self.title.append(data[:180])
        if self.ignore:
            return
        self.append(re.sub(r'\s+', ' ', data))
        if self.anchor and len(self.anchor[1]) < 5:
            self.anchor[1].append(data[:100])


def public_label(url):
    parts = urlsplit(url)
    return parts.hostname + parts.path[:140]


def extract_pdf(binary):
    try:
        from pypdf import PdfReader
    except ImportError:
        raise ValueError('PDF extraction is available in the managed build. You can also add a text export.') from None
    if not binary.startswith(b'%PDF-') or len(binary) > MAX_DOCUMENT:
        raise ValueError('The PDF is invalid or exceeds 6 MB.')
    try:
        reader = PdfReader(BytesIO(binary), strict=False)
        if reader.is_encrypted:
            raise ValueError('Unlock the PDF before adding it.')
        pages = []
        for index in range(min(35, len(reader.pages))):
            pages.append(reader.pages[index].extract_text() or '')
            if sum(map(len, pages)) >= MAX_TEXT:
                break
    except ValueError:
        raise
    except Exception:
        raise ValueError('The PDF could not be read.') from None
    text = '\n'.join(pages).strip()[:MAX_TEXT]
    if not text:
        raise ValueError('The PDF has no selectable text.')
    return text


def parse_source(url, media_type, data):
    parts = urlsplit(url)
    name = unquote(posixpath.basename(parts.path))[:180] or parts.hostname
    extension = posixpath.splitext(name)[1].lower()
    mime = media_type.partition(';')[0].lower().strip()
    # The URL with its original query is used only for retrieval and deduplication.
    citation = urlunsplit((parts.scheme, parts.netloc, parts.path, '', ''))
    source = {'title': name, 'url': citation, 'kind': 'website'}
    if extension in OFFICE_EXTENSIONS or (extension in TEXT_EXTENSIONS and mime not in ('text/html', 'application/xhtml+xml')):
        if len(data) > 2 * 1024 * 1024:
            raise ValueError('This linked document exceeds 2 MB. Download it and choose the file in CAT Bridge.')
        return {**source, 'kind': 'file', 'content': base64.b64encode(data).decode('ascii')}, []
    if mime == 'application/pdf' or data.startswith(b'%PDF-'):
        return {**source, 'kind': 'file', 'text': extract_pdf(data)}, []
    decoder = re.search(r'charset\s*=\s*["\']?([a-zA-Z0-9_.-]+)', media_type, re.I)
    encoding = decoder[1] if decoder else 'utf-8-sig'
    try:
        text = data.decode(encoding, errors='replace')
    except (LookupError, ValueError):
        text = data.decode('utf-8-sig', errors='replace')
    if mime in ('text/html', 'application/xhtml+xml'):
        parser = PageText()
        parser.feed(text)
        page = '\n'.join(line.strip() for line in ''.join(parser.parts).splitlines() if line.strip())
        if not page:
            raise ValueError('The page has no readable text.')
        title = re.sub(r'\s+', ' ', ''.join(parser.title)).strip()[:180] or public_label(citation)
        return {**source, 'title': title, 'text': page[:MAX_TEXT]}, parser.links
    if mime.startswith('text/') or mime in ('application/xml', 'application/json'):
        if not text.strip():
            raise ValueError('The link contains no readable text.')
        return {**source, 'kind': 'file', 'text': text.strip()[:MAX_TEXT]}, []
    raise ValueError('The link leads to an unsupported file type.')


def follow_pages(url, links, locale):
    hostname = urlsplit(url).hostname.removeprefix('www.')
    candidates = []
    for href, label in links:
        try:
            candidate = safe_url(urljoin(url, href))
        except ValueError:
            continue
        parts = urlsplit(candidate)
        if parts.hostname.removeprefix('www.') != hostname or candidate == url or parts.query:
            continue
        tags = re.split(r'[^a-z\d]+', unquote(parts.path + ' ' + label).lower())
        if set(tags) & {'login', 'signin', 'logout', 'checkout', 'cart', 'account', 'privacy', 'subscribe', 'unsubscribe'}:
            continue
        rank = (3 if locale and locale in tags else 0) + (2 if set(tags) & {
            'products', 'product', 'collection', 'collections', 'shop', 'about', 'produkter', 'kollektion', 'terminology', 'style',
        } else 0)
        if rank:
            candidates.append((-rank, candidate))
    return list(dict.fromkeys(candidate for _, candidate in sorted(candidates)))[:3]


def discover_links(payload):
    if not isinstance(payload, dict) or payload.get('mode') not in ('enhanced', 'full'):
        raise ValueError('Choose Enhanced or Full Discovery.')
    raw = payload.get('links')
    locale = payload.get('locale', '')
    if not isinstance(raw, list) or not 1 <= len(raw) <= 6 or not isinstance(locale, str) or len(locale) > 25:
        raise ValueError('Enter up to six reference links.')
    queue = [(safe_url(link), True) for link in raw]
    seen, sources, issues = set(), [], []
    deadline = time.monotonic() + 30
    binary_count = 0
    while queue and len(seen) < 9 and time.monotonic() < deadline:
        url, seed = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        try:
            final, mime, body = fetch_public(url, deadline)
            source, links = parse_source(final, mime, body)
            if 'content' in source:
                if binary_count >= 2:
                    raise ValueError('Add remaining downloads with the file picker.')
                binary_count += 1
            sources.append(source)
            if seed and payload['mode'] == 'full':
                primary = locale.lower().split('-')[0]
                queue.extend((candidate, False) for candidate in follow_pages(final, links, primary) if candidate not in seen)
        except (ValueError, OSError, http.client.HTTPException) as error:
            reason = str(error) if isinstance(error, ValueError) else 'The site could not be reached.'
            issues.append(f'{public_label(url)} · {reason}')
    if queue:
        issues.append('Some linked pages were outside this Discovery pass.')
    return {'sources': sources, 'issues': issues}


def read_pdf_request(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get('content'), str) or len(payload['content']) > 8 * 1024 * 1024:
        raise ValueError('Choose a PDF under 6 MB.')
    return {'text': extract_pdf(base64.b64decode(payload['content'], validate=True))}


def read_assignment_email(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get('content'), str) or len(payload['content']) > 8 * 1024 * 1024:
        raise ValueError('Choose an email file under 6 MB.')
    raw = base64.b64decode(payload['content'], validate=True)
    if not raw or len(raw) > MAX_DOCUMENT:
        raise ValueError('Choose an email file under 6 MB.')
    message = BytesParser(policy=policy.default).parsebytes(raw)
    if not message.get('subject') and not message.get('from'):
        raise ValueError('The file has no email subject or sender.')
    subject = ' '.join(str(message.get('subject', '')).split())[:180]
    sender = ' '.join(str(message.get('reply-to') or message.get('from', '')).split())[:250]
    plain, rich, links, attachments, issues = [], [], [], [], []
    for index, part in enumerate(message.walk()):
        if index >= 120:
            issues.append('The email contains more parts than can be read in one pass.')
            break
        if part.is_multipart():
            continue
        name = part.get_filename()
        if name:
            name = posixpath.basename(str(name).replace(chr(92), '/'))[:180]
            if posixpath.splitext(name)[1].lower() not in TEXT_EXTENSIONS | OFFICE_EXTENSIONS | {'.pdf'}:
                if part.get_content_disposition() == 'attachment':
                    issues.append(name + ' · Unsupported attachment format.')
                continue
            if len(attachments) >= 12:
                issues.append('Additional attachments can be added separately.')
                break
            data = part.get_payload(decode=True) or b''
            if data:
                attachments.append({'name': name, 'content': base64.b64encode(data).decode('ascii')})
            continue
        if part.get_content_type() not in ('text/plain', 'text/html'):
            continue
        try:
            content = part.get_content()[:MAX_TEXT]
        except (ValueError, LookupError):
            continue
        if part.get_content_type() == 'text/plain':
            plain.append(content)
        else:
            page = PageText()
            page.feed(content)
            rich.append(''.join(page.parts))
            links.extend(href for href, _ in page.links if href.startswith('https://'))
    body = '\n'.join(plain or rich).strip()[:MAX_TEXT]
    if not body and not attachments:
        raise ValueError('The email has no readable body or supported attachments.')
    return {'subject': subject, 'sender': sender, 'text': body, 'links': list(dict.fromkeys(links))[:25],
            'attachments': attachments, 'issues': issues}
