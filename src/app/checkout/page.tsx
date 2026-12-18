import Checkout from './checkout';
import { BrandIcon } from '@/aglabs/components/brand-icon';
import { Check, LockKeyhole } from 'lucide-react';
import './checkout.css';
export const metadata = {
  title: 'Assinar CRM + Tom | AG LABS',
  robots: { index: false, follow: false },
};
export default function Page() {
  return (
    <main className="tom-order">
      <header>
        <a href="https://tom.aglabs.ia.br/">
          <BrandIcon size={36} />
          Tom CRM
        </a>
        <span>
          <LockKeyhole size={14} /> Pagamento pelo Mercado Pago
        </span>
      </header>
      <div className="order-grid">
        <section aria-label="Resumo do pedido">
          <small>ASSINATURA MENSAL</small>
          <h1>
            CRM <em>+ Tom</em>
          </h1>
          <div className="order-price">
            R$ 149 <span>por mês, por empresa</span>
          </div>
          <ul>
            {[
              '1 número de WhatsApp para até 3 pessoas',
              'Conversas, contatos, funil de vendas e automações',
              'Tom para resumir conversas e escrever respostas',
              'Atendente de IA com a base da sua empresa',
            ].map((item) => (
              <li key={item}>
                <Check size={17} />
                {item}
              </li>
            ))}
          </ul>
          <p>
            Você conecta seu provedor de IA. O consumo de IA, as tarifas da Meta
            e os serviços de implantação da AG LABS são cobrados à parte.
          </p>
        </section>
        <section className="order-panel" aria-label="Finalizar assinatura">
          <Checkout />
        </section>
      </div>
      <footer>
        <a href="https://tom.aglabs.ia.br/#planos">← Ver planos</a>
        <a href="https://tom.aglabs.ia.br/termos">Termos</a>
        <a href="https://tom.aglabs.ia.br/privacidade">Privacidade</a>
      </footer>
    </main>
  );
}
