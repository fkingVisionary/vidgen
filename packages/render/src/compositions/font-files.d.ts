/** A font file a composition imports: the bundler emits it next to the bundle and gives its URL. */
declare module '*.ttf' {
  const url: string;
  export default url;
}
