import re

TAG = re.compile(r"[a-z0-9][a-z0-9_-]{0,29}")


def clean_tags(value: list[str]) -> list[str]:
    tags = [t.strip().lower() for t in value]
    if not all(TAG.fullmatch(t) for t in tags):
        raise ValueError("Tags use letters, numbers, - and _ (30 characters at most).")
    return list(dict.fromkeys(tags))
