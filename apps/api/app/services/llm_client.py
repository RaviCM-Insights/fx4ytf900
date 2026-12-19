import base64
import ssl
import sys

import certifi
import httpx
from openai import AsyncOpenAI

from app.core.config import settings


def create_tls_context() -> ssl.SSLContext:
    if sys.platform == "win32" and hasattr(ssl, "enum_certificates"):
        server_auth_oid = "1.3.6.1.5.5.7.3.1"
        certificates = [
            certificate
            for certificate, encoding, trust in ssl.enum_certificates("ROOT")
            if encoding == "x509_asn" and (trust is True or server_auth_oid in trust)
        ]
        if certificates:
            newline = chr(10)
            pem_bundle = "".join(
                "-----BEGIN CERTIFICATE-----"
                + newline
                + base64.b64encode(certificate).decode("ascii")
                + newline
                + "-----END CERTIFICATE-----"
                + newline
                for certificate in certificates
            )
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.load_verify_locations(cadata=pem_bundle)
            return context

    return ssl.create_default_context(cadata=certifi.contents())


def create_llm_client() -> AsyncOpenAI:
    api_keys = settings.all_nvidia_api_keys
    api_key = api_keys[0] if api_keys else None

    if not api_key:
        raise RuntimeError("Set NVIDIA_API_KEY in the API environment.")

    tls_context = create_tls_context()
    http_client = httpx.AsyncClient(verify=tls_context, timeout=90.0)
    return AsyncOpenAI(
        base_url=settings.nvidia_base_url,
        api_key=api_key,
        timeout=90.0,
        max_retries=2,
        http_client=http_client,
    )
