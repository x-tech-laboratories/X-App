// Names in the phone page's storage that both the page and the move of its data to the app's own daemon use.

// "false" where the user keeps the page quiet on the local network.
export const announce_on_network_key = (app_id: string): string => `${app_id}-announce-on-network`;
