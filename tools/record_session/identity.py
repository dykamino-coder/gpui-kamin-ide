"""Exact dispatch identities, with independent boundaries for non-dispatch actions."""

def boundaries(actions):
    def identity(index, action):
        dispatch = action.get("dispatch_id")
        if dispatch is not None:
            return ("dispatch", int(dispatch)), int(dispatch)
        start = (action.get("input") or {}).get("start_t", action["t"])
        return ("action", index), round(start * 1_000_000)

    identities = [identity(i, a) for i, a in enumerate(actions)]
    # Distinct actions without a dispatch remain independent even at equal times.
    ordered = sorted({key: ns for key, ns in identities}.items(), key=lambda item: (item[1], item[0]))
    successor = {key: ordered[i + 1][1] if i + 1 < len(ordered) else None
                 for i, (key, _) in enumerate(ordered)}
    return [(ns, successor[key]) for key, ns in identities]
