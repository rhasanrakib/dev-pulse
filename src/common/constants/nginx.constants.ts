import type { NginxTemplate } from '../../modules/nginx/interfaces/nginx-template.interface';

export const OP_END = '\u0000end';

export const NGINX_TEMPLATES: NginxTemplate[] = [
  {
    key: 'proxy',
    label: 'Reverse proxy',
    description: 'Forwards to an app port on this server, with WebSocket upgrade headers. For Nest and Next.js.',
    fields: ['domains', 'port', 'maxBodySize'],
    body: `server {
    listen 80;
    listen [::]:80;
    server_name {domains};

    client_max_body_size {maxBodySize};

    location / {
        proxy_pass http://127.0.0.1:{port};
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 300s;
    }
}
`,
  },
  {
    key: 'static',
    label: 'Static site',
    description: 'Serves files from a folder, falling back to index.html for single-page apps.',
    fields: ['domains', 'root'],
    body: `server {
    listen 80;
    listen [::]:80;
    server_name {domains};

    root {root};
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }
}
`,
  },
  {
    key: 'redirect',
    label: 'Redirect',
    description: 'Sends every request to another address, keeping the path.',
    fields: ['domains', 'target'],
    body: `server {
    listen 80;
    listen [::]:80;
    server_name {domains};

    return 301 {target}$request_uri;
}
`,
  },
  {
    key: 'blank',
    label: 'Blank',
    description: 'A bare server block to write yourself.',
    fields: ['domains'],
    body: `server {
    listen 80;
    listen [::]:80;
    server_name {domains};
}
`,
  },
];
