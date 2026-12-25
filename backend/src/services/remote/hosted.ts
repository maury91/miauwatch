import { localTransport, type Service, type Transport } from '@miauwatch/contract';

// Populated only by the combined app, before backend discovery starts.
const hosts = new Map<string, { transport: Transport; stop: () => Promise<void> }>();

export function registerHost(url: string, service: Service, stop: () => Promise<void>) {
  hosts.set(url, { transport: localTransport(service, { bytesBaseUrl: url }), stop });
}

export function hostedTransport(url: string) {
  return hosts.get(url)?.transport;
}

/** Whether the service at `url` runs inside this process. */
export function isHosted(url: string) {
  return hosts.has(url);
}

export interface HostedBroker {
  host: string;
  port: number;
  token?: string;
}

let broker: HostedBroker | undefined;

/** The broker the combined app started: used whatever the saved queue settings say. */
export function registerBroker(connection: HostedBroker | undefined) {
  broker = connection;
}

export function hostedBroker() {
  return broker;
}

export async function stopHosts() {
  const running = [...hosts.values()];
  hosts.clear();
  await Promise.all(running.map(host => host.stop()));
}
