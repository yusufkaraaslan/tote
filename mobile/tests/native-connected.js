export * from './native-fake.js';

// Inject the native transport boundary. Discovery still speaks the probe
// protocol and every host call/reconnect crosses an actual WebSocket.
export function socketFactory(address) {
  const port = TEST_PORTS[address];
  if (!port) throw Error('Unexpected test host');
  return new WebSocket('ws://127.0.0.1:' + port);
}
