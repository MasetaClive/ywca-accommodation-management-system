import {isIPv4} from 'node:net';
export const isPrivateIPv4=host=>isIPv4(host)&&((host.split('.')[0]==='10')||(host.split('.')[0]==='172'&&Number(host.split('.')[1])>=16&&Number(host.split('.')[1])<=31)||(host.split('.')[0]==='192'&&host.split('.')[1]==='168'));
export function validateBinding(mode,host){
 if(!['local','lan'].includes(mode))throw Error('Invalid ACCOMMO_DEPLOYMENT.');
 if(mode==='local'&&!['127.0.0.1','::1'].includes(host))throw Error('Local mode requires ACCOMMO_HOST to be 127.0.0.1 or ::1.');
 if(mode==='lan'&&host!=='127.0.0.1'&&!isPrivateIPv4(host))throw Error('Set ACCOMMO_HOST to the approved private IPv4 address or loopback.');
 return {privateLan:isPrivateIPv4(host)};
}
