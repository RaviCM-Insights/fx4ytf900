import os
import sys
import warnings
from getpass import GetPassWarning, getpass
from pathlib import Path

from dotenv import load_dotenv
from openai import APIConnectionError, APIStatusError, OpenAI


def main() -> None:
    load_dotenv(Path(__file__).with_name(".env"), encoding="utf-8-sig")
    key = os.getenv("ITERACOMPUTE_API_KEY", "").strip()
    if not key:
        key = next((k.strip() for k in os.getenv("ITERACOMPUTE_API_KEYS", "").split(";") if k.strip()), "")
    if not key and sys.stdin.isatty():
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", GetPassWarning)
                key = getpass("IteraCompute API key: ").strip()
        except GetPassWarning:
            pass  # This console cannot hide input. Require the environment variable.
        except (EOFError, KeyboardInterrupt):
            raise SystemExit("Cancelled.") from None
    if not key:
        raise SystemExit("Set ITERACOMPUTE_API_KEY in the root .env or terminal.")

    model = os.getenv("ITERACOMPUTE_MODEL", "").strip() or "qwen/qwen3.8-27b"
    with OpenAI(api_key=key, base_url="https://api.iteracompute.com/v1") as client:
        try:
            response = client.chat.completions.create(
                model=model,
                messages=[{"role": "user", "content": "How do you work and which model are you?"}],
                max_tokens=500,
            )
        except APIConnectionError:
            raise SystemExit("Could not connect to IteraCompute. Check your network.") from None
        except APIStatusError as exc:
            if exc.status_code == 401:
                raise SystemExit("IteraCompute rejected ITERACOMPUTE_API_KEY.") from None
            raise SystemExit(f"IteraCompute returned HTTP {exc.status_code} for {model}.") from None

    if not response.choices:
        raise SystemExit("IteraCompute returned no completions.")
    print(response.choices[0].message.content)
    print("Token usage:", response.usage)


if __name__ == "__main__":
    main()
