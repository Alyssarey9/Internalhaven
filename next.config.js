/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // This option allows you to use JSX syntax in .js files
  // which is what we need for our JavaScript-only approach
  pageExtensions: ['jsx', 'js'],
  async redirects() {
    return [{ source: '/services', destination: '/', permanent: true }];
  },
};

module.exports = nextConfig; 