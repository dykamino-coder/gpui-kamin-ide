"""Series boundaries require producer provenance, never action names."""


def admit_origin(row, version):
    origin = row.get("origin")
    dispatch = row.get("dispatch_id")
    if version == 2 and dispatch is not None:
        origin = {"kind": "dispatch", "id": dispatch}
    if isinstance(origin, dict):
        if origin.get("kind") == "dispatch":
            identity = origin.get("id")
            if isinstance(identity, str) and identity.lstrip("-").isdigit() and identity == dispatch:
                row["origin"] = origin
                return True
        elif origin.get("kind") == "autonomous" and version >= 3:
            if isinstance(origin.get("source"), str) and origin["source"] and dispatch is None:
                timestamp = origin.get("at_ns")
                if timestamp is None or isinstance(timestamp, str) and timestamp.lstrip("-").isdigit():
                    row["origin"] = origin
                    return True
    row["origin"] = {"kind": "unknown"}
    row["dispatch_id"] = None
    return False

def boundaries(actions):
    def identity(index, action):
        origin = action["origin"]
        if origin["kind"] == "dispatch":
            return ("dispatch", int(origin["id"])), int(origin["id"])
        start = int(origin["at_ns"]) if origin.get("at_ns") is not None else round(action["t"] * 1_000_000)
        return (("action", index) if origin["kind"] == "autonomous" else None), start

    identities = [identity(i, a) for i, a in enumerate(actions)]
    # Unknown provenance cannot invent an independent boundary.
    ordered = sorted({key: ns for key, ns in identities if key is not None}.items(), key=lambda item: (item[1], item[0]))
    successor = {key: ordered[i + 1][1] if i + 1 < len(ordered) else None
                 for i, (key, _) in enumerate(ordered)}
    return [(ns, successor[key] if key is not None else next((t for _, t in ordered if t > ns), None))
            for key, ns in identities]
