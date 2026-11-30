// The Sign up buttons go to <APP_URL>/signup, the hosted OpenPocket app (same variable and default as site/build.mjs).
const appUrl = (process.env.APP_URL || 'https://open-pocket.vercel.app').replace(/\/+$/, '');
export default {
  plugins: [{ name: 'app-url', transformIndexHtml: (html) => html.replaceAll('__APP_URL__', appUrl) }],
};
