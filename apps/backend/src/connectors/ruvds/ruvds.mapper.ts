import type { ServiceData } from '../connector.interface';
import type { RuvdsServer } from './ruvds.types';

export function mapRuvdsServer(server: RuvdsServer): ServiceData {
  return {
    externalId: String(server.virtual_server_id),
    name: server.user_comment?.trim() || `ruvds-${server.virtual_server_id}`,
    type: 'vps',
    nextBilling:
      typeof server.paid_till === 'string' ? new Date(server.paid_till) : server.paid_till,
    meta: {
      status: server.status,
      datacenter: server.datacenter,
      cpu: server.cpu,
      ram: server.ram,
      disk: server.drive,
    },
  };
}
