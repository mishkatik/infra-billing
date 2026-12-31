import { Injectable } from '@nestjs/common';
import { AezaConnector } from './aeza/aeza.connector';
import { parseAezaCredentials } from './aeza/aeza.types';
import { FourVpsConnector } from './4vps/4vps.connector';
import type { FourVpsCredentials } from './4vps/4vps.types';
import { BegetConnector } from './beget/beget.connector';
import type { BegetCredentials } from './beget/beget.types';
import { BillmgrConnector } from './billmgr/billmgr.connector';
import type { BillmgrCredentials } from './billmgr/billmgr.types';
import { CloudflareConnector } from './cloudflare/cloudflare.connector';
import type { CloudflareCredentials } from './cloudflare/cloudflare.types';
import { CloudRuConnector } from './cloudru/cloudru.connector';
import { GoogleCloudConnector } from './googlecloud/googlecloud.connector';
import { AwsConnector } from './aws/aws.connector';
import type { AwsCredentials } from './aws/aws.types';
import { Connector } from './connector.interface';
import { DatapacketConnector } from './datapacket/datapacket.connector';
import { DoubleServersConnector } from './doubleservers/doubleservers.connector';
import type { DoubleServersCredentials } from './doubleservers/doubleservers.types';
import { GcoreConnector } from './gcore/gcore.connector';
import { UltaHostConnector } from './ultahost/ultahost.connector';
import { H2NexusConnector } from './h2nexus/h2nexus.connector';
import { SenkoConnector } from './senko/senko.connector';
import { OneCentConnector } from './1cent/1cent.connector';
import { GigahostConnector } from './gigahost/gigahost.connector';
import { ServerspaceConnector } from './serverspace/serverspace.connector';
import type { ServerspaceCredentials } from './serverspace/serverspace.types';
import { HetznerConnector } from './hetzner/hetzner.connector';
import { HostkeyConnector } from './hostkey/hostkey.connector';
import { HostbillConnector } from './hostbill/hostbill.connector';
import type { HostbillCredentials } from './hostbill/hostbill.types';
import { IshostingConnector } from './ishosting/ishosting.connector';
import { parseIshostingCredentials } from './ishosting/ishosting.types';
import { AkenaiConnector } from './akenai/akenai.connector';
import { HostvdsConnector } from './hostvds/hostvds.connector';
import type { HostvdsCredentials } from './hostvds/hostvds.types';
import { HostupConnector } from './hostup/hostup.connector';
import { LinodeConnector } from './linode/linode.connector';
import { NetcupConnector } from './netcup/netcup.connector';
import { NetangelsConnector } from './netangels/netangels.connector';
import { NetlenConnector } from './netlen/netlen.connector';
import { NodehostConnector } from './nodehost/nodehost.connector';
import { OpenRouterConnector } from './openrouter/openrouter.connector';
import { parseOpenRouterCredentials } from './openrouter/openrouter.types';
import { PorkbunConnector } from './porkbun/porkbun.connector';
import type { PorkbunCredentials } from './porkbun/porkbun.types';
import { RuvdsConnector } from './ruvds/ruvds.connector';
import { SelectelConnector } from './selectel/selectel.connector';
import type { SelectelCredentials } from './selectel/selectel.types';
import { SpaceshipConnector } from './spaceship/spaceship.connector';
import type { SpaceshipCredentials } from './spaceship/spaceship.types';
import { StormwallConnector } from './stormwall/stormwall.connector';
import { TimewebConnector } from './timeweb/timeweb.connector';
import { TubeHostingConnector } from './tubehosting/tubehosting.connector';
import { parseTubeHostingCredentials } from './tubehosting/tubehosting.types';
import { VdsinaConnector } from './vdsina/vdsina.connector';
import type { VdsinaCredentials } from './vdsina/vdsina.types';
import { VkCloudConnector } from './vkcloud/vkcloud.connector';
import { VultrConnector } from './vultr/vultr.connector';
import { YandexConnector } from './yandex/yandex.connector';
import type { YandexCredentials } from './yandex/yandex.types';

@Injectable()
export class ConnectorFactory {
  /**
   * Build a connector for a syncable provider kind. Throws for unknown kinds and
   * for `manual` (manual providers are not synced; the sync skips them upstream).
   */
  create(kind: string, token: string): Connector {
    switch (kind) {
      case 'timeweb':
        return new TimewebConnector(token);
      case 'hetzner':
        return new HetznerConnector(token);
      case 'hostkey':
        return new HostkeyConnector(token);
      case 'netlen':
        // Netlen secret is the raw API key (single string, sent as the X-API-Key header).
        return new NetlenConnector(token);
      case 'netcup':
        // netcup secret is the OAuth2 offline refresh token (single string, like timeweb).
        return new NetcupConnector(token);
      case 'hostbill':
        // For HostBill the decrypted secret is JSON: { baseUrl, username, password }.
        return new HostbillConnector(JSON.parse(token) as HostbillCredentials);
      case 'billmgr':
        // BILLmanager secret is JSON: { baseUrl, username, password }.
        return new BillmgrConnector(JSON.parse(token) as BillmgrCredentials);
      case 'selectel':
        // Selectel secret is JSON: { accountId, username, password } (Keystone service user).
        return new SelectelConnector(JSON.parse(token) as SelectelCredentials);
      case '4vps':
        // 4VPS secret is JSON: { token, panelId? }.
        return new FourVpsConnector(JSON.parse(token) as FourVpsCredentials);
      case 'beget':
        // Beget secret is JSON: { username (login), password, totpSecret?, apiPassword? }.
        return new BegetConnector(JSON.parse(token) as BegetCredentials);
      case 'porkbun':
        // Porkbun secret is JSON: { apiKey, secretApiKey } (X-API-Key / X-Secret-API-Key headers).
        return new PorkbunConnector(JSON.parse(token) as PorkbunCredentials);
      case 'spaceship':
        // Spaceship secret is JSON: { apiKey, apiSecret } (X-API-Key / X-API-Secret headers).
        return new SpaceshipConnector(JSON.parse(token) as SpaceshipCredentials);
      case 'vultr':
        // Vultr secret is the raw API key (single string, sent as the Authorization Bearer header).
        return new VultrConnector(token);
      case 'linode':
        // Linode secret is the raw Personal Access Token (sent as the Authorization Bearer header).
        return new LinodeConnector(token);
      case 'aeza':
        // Aeza secret is JSON: { token, baseUrl? } — baseUrl picks the .net/.ru branch. Providers
        // saved before the branch field hold the bare API key; the parser accepts both.
        return new AezaConnector(parseAezaCredentials(token));
      case 'vdsina':
        // VDSina secret is JSON: { token, baseUrl? } — baseUrl picks the .ru/.com branch.
        return new VdsinaConnector(JSON.parse(token) as VdsinaCredentials);
      case 'ruvds':
        return new RuvdsConnector(token);
      case 'cloudflare':
        // Cloudflare secret is JSON: { accountId, apiToken } (account-scoped registrar + billing).
        return new CloudflareConnector(JSON.parse(token) as CloudflareCredentials);
      case 'netangels':
        return new NetangelsConnector(token);
      case 'stormwall':
        // StormWall secret is the raw API key (single string, sent as the x-api-key header).
        return new StormwallConnector(token);
      case 'yandex':
        // Yandex Cloud secret is JSON: { keyId, serviceAccountId, privateKey, folderId?,
        // billingAccountId? }, normalized from the service-account authorized key.
        return new YandexConnector(JSON.parse(token) as YandexCredentials);
      case 'doubleservers':
        // Double Servers secret is JSON: { username (email), password, totpSecret? }.
        return new DoubleServersConnector(JSON.parse(token) as DoubleServersCredentials);
      case 'openrouter':
        return new OpenRouterConnector(parseOpenRouterCredentials(token));
      case 'hostup':
        // HostUp secret is the raw API key (single string, sent as the Authorization Bearer header).
        return new HostupConnector(token);
      case 'hostvds':
        // HostVDS / CloudCore secret is JSON: { username, password, baseUrl? } — the OpenStack
        // user from the panel's API tab; baseUrl picks the brand.
        return new HostvdsConnector(JSON.parse(token) as HostvdsCredentials);
      case 'datapacket':
        // DataPacket secret is the raw API key (single string, sent as the Authorization Bearer header).
        return new DatapacketConnector(token);
      case 'tubehosting':
        // Tube-Hosting secret is the raw API key (th_…). Accounts saved before API keys existed hold
        // the panel login as JSON; the parser accepts both.
        return new TubeHostingConnector(parseTubeHostingCredentials(token));
      case 'gcore':
        // Gcore secret is the raw permanent API token (sent as `Authorization: APIKey <token>`).
        return new GcoreConnector(token);
      case 'nodehost':
        // NodeHost secret is the raw API key (single string, sent as the Authorization Bearer header).
        return new NodehostConnector(token);
      case 'ishosting':
        // ishosting secret is JSON: { token, baseUrl? } — baseUrl picks the .com/.io client area.
        // Providers saved before the field hold the bare API token; the parser accepts both.
        return new IshostingConnector(parseIshostingCredentials(token));
      case 'akenai':
        // Akenai secret is the raw API token (ak_…, sent as the Authorization Bearer header).
        return new AkenaiConnector(token);
      case 'cloudru':
        return new CloudRuConnector(JSON.parse(token));
      case 'vkcloud':
        // VK Cloud secret is JSON: { username, password, projectId, pid? } (Keystone user).
        return new VkCloudConnector(JSON.parse(token));
      case 'googlecloud':
        return new GoogleCloudConnector(JSON.parse(token));
      case 'aws':
        return new AwsConnector(JSON.parse(token) as AwsCredentials);
      case 'ultahost':
        return new UltaHostConnector(token);
      case 'h2nexus':
        // H2NEXUS secret is the raw API key (h2k_…, sent as the Authorization Bearer header).
        return new H2NexusConnector(token);
      case 'senko':
        // Senko secret is the raw API token (snk_…, sent as the Authorization Bearer header).
        return new SenkoConnector(token);
      case '1cent':
        // 1Cent.host secret is the raw API key (cx_…, sent as the Authorization Bearer header).
        return new OneCentConnector(token);
      case 'gigahost':
        // Gigahost secret is the raw API key (flux_live_…, sent as the Authorization Bearer header).
        return new GigahostConnector(token);
      case 'serverspace':
        // Serverspace secret is JSON: { token, baseUrl? } — baseUrl picks the regional site.
        return new ServerspaceConnector(JSON.parse(token) as ServerspaceCredentials);
      default:
        throw new Error(`Connector for kind="${kind}" is not supported`);
    }
  }
}
