// The channel wire numbers live with the SDK, whose session speaks them (the packed SDK carries them).
export {
  WIRE,
  WIRE_OLDEST,
  type WireChannel,
  WIRE_HEADER,
  type WireRefusal,
  type WireAgreement,
  peerWire,
  wireRefusalPrefix,
  agreeWire,
  readWireAnswer,
  readWireRefusal,
} from '@kamin/bridge-client/protocol'
