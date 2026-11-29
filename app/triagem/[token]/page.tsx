import TriagemPaciente from "./TriagemPaciente";

export const metadata = { title: "Triagem e termo | Harmonize" };

export default async function TriagemPage(props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params;
  return <TriagemPaciente token={token} />;
}
