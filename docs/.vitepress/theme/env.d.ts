declare module "virtual:api-spec" {
  type Spec = import("../spec").Spec;
  const spec: Spec;
  export default spec;
}
