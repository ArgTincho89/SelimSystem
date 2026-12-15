# language: es
@ui @rental @regression
Característica: Cobro mensual de un alquiler con varias modalidades
  Para registrar el cobro de un mes completo de alquiler
  Como usuario autenticado
  Quiero cobrar todas las modalidades del mes desde Avisos y poder deshacerlo

  Antecedentes:
    Dado que existe un usuario autenticado en el navegador
    Y que el inmueble "Casa Mensual" tiene un alquiler de locación 100000 con IVA 21, comodato 50000 y mutuo 30000 desde el mes pasado

  Escenario: Cobrar un mes en dos tandas desde Avisos y deshacer ambos cobros
    Cuando abro la página de avisos
    Entonces hay 6 avisos de alquiler pendientes
    Y hay 2 avisos de alquiler de cada modalidad "Locación", "Comodato" y "Mutuo"
    Cuando cobro el primer aviso de "Locación" en la cuenta "Cuenta alquileres"
    Entonces hay 5 avisos de alquiler pendientes
    Cuando cobro el primer aviso de "Comodato" junto con "Mutuo" en la cuenta "Cuenta alquileres"
    Entonces hay 3 avisos de alquiler pendientes
    Y hay 1 aviso de alquiler de cada modalidad "Locación", "Comodato" y "Mutuo"
    Cuando deshago el cobro del mes cobrado desde la pestaña Períodos del alquiler del inmueble "Casa Mensual"
    Y abro la página de avisos
    Entonces hay 6 avisos de alquiler pendientes
