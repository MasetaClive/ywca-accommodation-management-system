import {defineConfig} from 'vite';import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],cacheDir:'.test-vite-cache/dev',server:{host:'127.0.0.1',port:5231,strictPort:true,proxy:{'/api':'http://127.0.0.1:4231'}}});
