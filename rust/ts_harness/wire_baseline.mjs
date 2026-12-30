// What a late joiner gets, and not what the server has: a snapshot, there and back in the bytes of the game's own codec.
import './own_checkout.mjs';
const { liveWireCodec, WireMessageType } = await import('nova/dist/src/communication/wire_schemas.js');
const { decodeWireOrThrow } = await import('nova/dist/src/communication/wire_codec.js');
const { MessageType } = await import('nova/dist/src/communication/communicator_message.js');

/** `snapshot` of tick `tick` as a joiner has it. */
export function crossed(snapshot, tick) {
    const codec = liveWireCodec(), rollback = { kind: 'catchUp', tick, settled: tick, records: [], baseline: { tick, snapshot } };
    const said = WireMessageType.encode({ message: { type: MessageType.message, message: { room: 'x', message: { rollback } } } });
    return decodeWireOrThrow(codec, WireMessageType, codec.encode(said)).message.message.message.rollback.baseline.snapshot;
}
