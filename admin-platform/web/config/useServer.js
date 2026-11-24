export default () => ({
    host: '127.0.0.1',
    port: 9211,
    strictPort: true,
    proxy: {
        '/api': {
            target: 'http://127.0.0.1:8040',
        },
    },
})
