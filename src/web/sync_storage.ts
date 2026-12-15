// Where a phone's page keeps its sync keys and paired devices: the app's own local storage, which no other app can read.

import type { DeviceAddresses, PeerIdentity, PeerRecord, PeerStorage, SavedServer } from "../sync_protocol.ts";

export interface LocalSyncStorageOptions {
  // The local storage key, such as "x-tasks-sync-peers".
  key: string;
  // Runs before another device's changes replace this copy's data, such as to back the database up.
  back_up_before_replace: PeerStorage["back_up_before_replace"];
}

interface SavedPeers {
  identity?: PeerIdentity;
  peers?: PeerRecord[];
  server?: SavedServer | null;
  // The name the user gave this device.
  name?: string;
  // The addresses the user gave each device, by device id.
  device_addresses?: Record<string, DeviceAddresses>;
}

export function local_sync_storage({ key, back_up_before_replace }: LocalSyncStorageOptions): PeerStorage {
  function read(): SavedPeers {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as SavedPeers;
      return saved && typeof saved === "object" ? saved : {};
    } catch {
      return {};
    }
  }

  const write = (changes: SavedPeers) => localStorage.setItem(key, JSON.stringify({ ...read(), ...changes }));

  return {
    read_identity: () => read().identity ?? null,
    write_identity: (identity) => write({ identity }),
    read_peers: () => (Array.isArray(read().peers) ? read().peers! : []),
    write_peers: (peers) => write({ peers }),
    read_name: () => (typeof read().name === "string" ? read().name! : null),
    write_name: (name) => write({ name }),
    read_device_addresses: () => {
      const book = read().device_addresses;
      return book && typeof book === "object" ? book : {};
    },
    write_device_addresses: (device_addresses) => write({ device_addresses }),
    read_server: () => read().server ?? null,
    write_server: (server) => write({ server }),
    back_up_before_replace,
  };
}
